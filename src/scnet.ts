import { Deferred, Effect, Fiber, FileSystem, Schema, type Scope, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { NomusicError } from "#shared/errors"
import type { Backend, Output } from "./backend.ts"
import {
  COMMAND_TIMEOUT,
  FILTER_OUTPUT,
  FILTER_RATE,
  FILTER_TARGET_PROP,
  GPU_START_TIMEOUT,
  NVIDIA_DEVICE_PATH,
  SCNET_SCRIPT_NAME,
  WORKER_READY_LINE,
} from "./constants.ts"
import { failed, nomusicErrors } from "./errors.ts"
import { Paths } from "./paths.ts"

const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String))
const WORKER_STREAMING_LINE = "STREAMING"

export const nullSinkArgs = (output: Output): ReadonlyArray<string> => [
  "load-module",
  "module-null-sink",
  `sink_name=${output.virtualSinkName}`,
  `rate=${FILTER_RATE}`,
  "channels=2",
  "channel_map=front-left,front-right",
  `sink_properties=device.description=${quote(output.virtualSinkDescription)} ${FILTER_TARGET_PROP}=${quote(output.targetSink)}`,
]

const exitReason = (exitCode: Effect.Effect<ChildProcessSpawner.ExitCode, { readonly message: string }>) =>
  exitCode.pipe(
    Effect.match({ onSuccess: (code) => `exit code ${code}`, onFailure: (error) => error.message }),
  )

const runPactl = Effect.fn("scnetRoformer.pactl")(
  function* (
    spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
    args: ReadonlyArray<string>,
  ): Effect.fn.Return<string, NomusicError, Scope.Scope> {
    const handle = yield* spawner
      .spawn(ChildProcess.make("pactl", [...args], { stdin: "ignore", forceKillAfter: COMMAND_TIMEOUT }))
      .pipe(Effect.mapError(failed))
    const [out, err, code] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText, Stream.mkString),
        handle.stderr.pipe(Stream.decodeText, Stream.mkString),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.mapError(failed))
    if (code !== 0) return yield* new NomusicError({ message: `pactl ${args[0] ?? ""}: ${String.trim(err)}` })
    return String.trim(out)
  },
  Effect.scoped,
)

export const scnetRoformer = Effect.gen(function* () {
  const paths = yield* Paths
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const sourceScript = paths.join(paths.pythonDir, SCNET_SCRIPT_NAME)
  const cachedScript = paths.join(paths.cacheDir, SCNET_SCRIPT_NAME)

  // uv keys a script's cached environment on its path, so copy to a stable cache path only when changed.
  const syncScript = Effect.gen(function* () {
    yield* fs.makeDirectory(paths.cacheDir, { recursive: true })
    yield* fs.makeDirectory(paths.modelCacheDir, { recursive: true })
    const source = yield* fs.readFileString(sourceScript)
    const current = yield* fs.readFileString(cachedScript).pipe(Effect.orElseSucceed(() => ""))
    if (current !== source) yield* fs.writeFileString(cachedScript, source)
    return cachedScript
  })

  const probe = Effect.gen(function* () {
    if (
      Bun.which("pipewire") === null ||
      Bun.which("pactl") === null ||
      Bun.which("pw-cat") === null ||
      Bun.which("uv") === null
    ) {
      return nomusicErrors.missingGpuTools
    }
    const hasGpuDevice = yield* fs.exists(NVIDIA_DEVICE_PATH).pipe(Effect.orElseSucceed(() => false))
    if (Bun.which("nvidia-smi") === null || !hasGpuDevice) return nomusicErrors.missingGpu
    if (!(yield* fs.exists(sourceScript).pipe(Effect.orElseSucceed(() => false)))) {
      return nomusicErrors.missingScript(sourceScript)
    }
    return ""
  })

  const prepare = Effect.gen(function* () {
    const script = yield* syncScript
    const handle = yield* spawner.spawn(
      ChildProcess.make("uv", ["run", "--quiet", "--script", script, "--prepare", "--cache-dir", paths.modelCacheDir], {
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
        forceKillAfter: COMMAND_TIMEOUT,
      }),
    )
    const code = yield* handle.exitCode
    if (code !== 0) {
      return yield* new NomusicError({ message: nomusicErrors.prepareFailed("scnet-roformer", `exit code ${code}`) })
    }
  }).pipe(Effect.scoped, Effect.mapError(failed))

  const start = Effect.fn("scnetRoformer.start")(function* (output: Output) {
    const script = yield* syncScript
    const worker = yield* spawner.spawn(
      ChildProcess.make(
        "uv",
        [
          "run",
          "--quiet",
          "--script",
          script,
          "--cache-dir",
          paths.modelCacheDir,
          "--source",
          output.virtualSinkName,
          "--target",
          output.targetSink,
          "--output-name",
          FILTER_OUTPUT,
          "--wait-stdin",
        ],
        {
          stdin: "pipe",
          stdout: "pipe",
          stderr: "inherit",
          forceKillAfter: COMMAND_TIMEOUT,
        },
      ),
    )

    const ready = yield* Deferred.make<boolean>()
    const streaming = yield* Deferred.make<boolean>()
    const readSignals = worker.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) => {
        const token = String.trim(line)
        if (token === WORKER_READY_LINE) return Deferred.succeed(ready, true).pipe(Effect.asVoid)
        if (token === WORKER_STREAMING_LINE) return Deferred.succeed(streaming, true).pipe(Effect.asVoid)
        return Effect.void
      }),
      Effect.ignore,
    )
    yield* Effect.forkScoped(readSignals)

    const workerExit = yield* worker.exitCode.pipe(exitReason, Effect.forkScoped)
    const waitWorkerExit = Fiber.join(workerExit)

    yield* ready.pipe(
      Deferred.await,
      Effect.raceFirst(
        waitWorkerExit.pipe(Effect.flatMap((reason) => Effect.fail(new NomusicError({ message: reason })))),
      ),
    )

    yield* Effect.acquireRelease(
      runPactl(spawner, nullSinkArgs(output)).pipe(
        Effect.timeoutOrElse({
          duration: COMMAND_TIMEOUT,
          orElse: () => Effect.fail(new NomusicError({ message: nomusicErrors.timeout("load-module") })),
        }),
      ),
      (moduleId) =>
        runPactl(spawner, ["unload-module", moduleId]).pipe(
          Effect.timeoutOrElse({
            duration: COMMAND_TIMEOUT,
            orElse: () => Effect.void,
          }),
          Effect.ignore,
        ),
    )

    yield* Stream.make("GO\n").pipe(Stream.encodeText, Stream.run(worker.stdin))

    yield* streaming.pipe(
      Deferred.await,
      Effect.raceFirst(
        waitWorkerExit.pipe(Effect.flatMap((reason) => Effect.fail(new NomusicError({ message: reason })))),
      ),
    )

    return { wait: waitWorkerExit }
  }, Effect.mapError(failed))

  return {
    id: "scnet-roformer",
    label: "SCNet-RoFormer",
    device: "gpu",
    description: "GPU stereo music/vocal separation (CUDA, ~325 ms latency).",
    startTimeout: GPU_START_TIMEOUT,
    probe,
    prepare,
    start,
  } satisfies Backend
})
