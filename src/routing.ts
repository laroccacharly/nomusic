import { Array, Effect, Fiber, Option, Schedule, type Scope, String } from "effect"
import { NomusicError, RecordingActiveError } from "#shared/errors"
import type { Backend } from "./backend.ts"
import { FILTER_OUTPUT, NODE_RETRY, START_TIMEOUT, VIRTUAL_DESCRIPTION, VIRTUAL_SINK } from "./constants.ts"
import { nomusicErrors } from "./errors.ts"
import type { Playback, PlaybackInput, PlaybackSink, PlaybackSource, PlaybackSourceOutput } from "./playback.ts"

type Audio = Playback["Service"]

const isTrue = (value: Option.Option<string | boolean>) => Option.exists(value, (v) => v === true || v === "true")

const sinkIndex = (audio: Audio, name: string) =>
  audio.sinks.pipe(
    Effect.map(Array.findFirst((sink) => sink.name === name)),
    Effect.map(Option.map((sink) => sink.index)),
  )

const targetOf = Effect.fn("nomusic.target")(function* (audio: Audio): Effect.fn.Return<string, NomusicError> {
  const name = yield* audio.current
  const sinks = yield* audio.sinks
  if (name === VIRTUAL_SINK || Array.some(sinks, (sink) => sink.name === VIRTUAL_SINK)) {
    return yield* new NomusicError({ message: nomusicErrors.conflict })
  }
  if (name === "" || !Array.some(sinks, (sink) => sink.name === name)) {
    return yield* new NomusicError({ message: nomusicErrors.noTarget })
  }
  return name
})

export const isPinned = (input: PlaybackInput): boolean => {
  if (input.properties["node.name"] === FILTER_OUTPUT) return true
  if (isTrue(Option.fromUndefinedOr(input.properties["node.dont-move"]))) return true
  const target = input.properties["target.object"] ?? ""
  return target !== "" && target !== VIRTUAL_SINK
}

export const movable = (inputs: ReadonlyArray<PlaybackInput>, sink: number) =>
  Array.filter(inputs, (input) => input.sink === sink && !isPinned(input))

const monitorIndices = (
  sinks: ReadonlyArray<PlaybackSink>,
  sources: ReadonlyArray<PlaybackSource>,
  sinkNames: ReadonlyArray<string>,
): ReadonlySet<number> => {
  const wanted = new Set(Array.filter(sinkNames, String.isNonEmpty))
  const wantedMonitors = new Set(Array.map(Array.fromIterable(wanted), (sink) => `${sink}.monitor`))
  const indices = new Set<number>()
  for (const sink of sinks) {
    if (wanted.has(sink.name)) indices.add(sink.index)
  }
  for (const source of sources) {
    const isMonitorClass = source.properties["device.class"] === "monitor"
    const nodeName = source.properties["node.name"] ?? ""
    if ((isMonitorClass && wanted.has(nodeName)) || wantedMonitors.has(source.name)) indices.add(source.index)
  }
  return indices
}

export const hasProductionCapture = (
  sinks: ReadonlyArray<PlaybackSink>,
  sources: ReadonlyArray<PlaybackSource>,
  sourceOutputs: ReadonlyArray<PlaybackSourceOutput>,
  sinkNames: ReadonlyArray<string>,
): boolean => {
  const wanted = new Set(Array.filter(sinkNames, String.isNonEmpty))
  if (wanted.size === 0) return false
  const monitors = monitorIndices(sinks, sources, sinkNames)
  return Array.some(sourceOutputs, (output) => {
    if (String.toLowerCase(output.properties["media.role"] ?? "") !== "production") return false
    if (monitors.has(output.source)) return true
    return (
      isTrue(Option.fromUndefinedOr(output.properties["stream.capture.sink"])) &&
      wanted.has(output.properties["target.object"] ?? "")
    )
  })
}

export const requireNoRecording = Effect.fn("nomusic.requireNoRecording")(function* (
  audio: Audio,
  sinkNames: ReadonlyArray<string>,
): Effect.fn.Return<void, NomusicError | RecordingActiveError> {
  const [sinks, sources, sourceOutputs] = yield* Effect.all([audio.sinks, audio.sources, audio.sourceOutputs], {
    concurrency: "unbounded",
  })
  if (hasProductionCapture(sinks, sources, sourceOutputs, sinkNames)) {
    return yield* new RecordingActiveError({ message: nomusicErrors.recording })
  }
})

// An application can close or follow the new default between list and move.
const move = (audio: Audio, input: PlaybackInput, to: string) =>
  audio.move(input.index, to).pipe(
    Effect.catch((error) =>
      audio.inputs.pipe(
        Effect.flatMap((remaining) => {
          if (Array.some(remaining, (item) => item.index === input.index && item.sink === input.sink))
            return Effect.fail(error)
          return Effect.void
        }),
      ),
    ),
  )

const moveFrom = Effect.fn("nomusic.moveFrom")(function* (
  audio: Audio,
  from: string,
  to: string,
): Effect.fn.Return<void, NomusicError> {
  const source = yield* sinkIndex(audio, from)
  if (Option.isNone(source)) return
  const inputs = yield* audio.inputs
  // One unmovable stream mustn't prevent restoration of all the others.
  const [, failures] = yield* Effect.partition(movable(inputs, source.value), (input) => move(audio, input, to), {
    concurrency: 1,
  })
  if (failures[0] !== undefined) return yield* failures[0]
})

export const restore = (audio: Audio, target: string) =>
  audio
    .setDefault(target)
    .pipe(
      Effect.catch(Effect.logError),
      Effect.andThen(moveFrom(audio, VIRTUAL_SINK, target)),
      Effect.catch(Effect.logError),
    )

const connect = Effect.fn("nomusic.connect")(function* (
  backend: Backend,
  audio: Audio,
): Effect.fn.Return<
  { readonly targetSink: string; readonly wait: Effect.Effect<string> },
  NomusicError | RecordingActiveError,
  Scope.Scope
> {
  const targetSink = yield* targetOf(audio)
  yield* requireNoRecording(audio, [targetSink])
  const process = yield* backend.start({
    virtualSinkName: VIRTUAL_SINK,
    virtualSinkDescription: VIRTUAL_DESCRIPTION,
    targetSink,
  })
  const watch = yield* Effect.forkScoped(process.wait)
  const wait = Fiber.join(watch)
  const switchOutput = Effect.gen(function* () {
    yield* sinkIndex(audio, VIRTUAL_SINK).pipe(
      Effect.repeat({ schedule: Schedule.spaced(NODE_RETRY), while: Option.isNone }),
    )
    // LIFO: roll back even a partial switch, while the backend still owns its sink.
    yield* Effect.addFinalizer(() => restore(audio, targetSink))
    yield* audio.setDefault(VIRTUAL_SINK)
    yield* moveFrom(audio, targetSink, VIRTUAL_SINK)
  })
  yield* Effect.raceFirst(
    switchOutput,
    wait.pipe(Effect.flatMap((message) => Effect.fail(new NomusicError({ message: nomusicErrors.stopped(message) })))),
  )
  return { targetSink, wait }
})

export const route = (backend: Backend, audio: Audio) =>
  connect(backend, audio).pipe(
    Effect.timeoutOrElse({
      duration: backend.startTimeout ?? START_TIMEOUT,
      orElse: () => Effect.fail(new NomusicError({ message: nomusicErrors.startup })),
    }),
  )
