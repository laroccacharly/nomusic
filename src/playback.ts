import { Context, Effect, Layer, Schema, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { NomusicError } from "#shared/errors"
import { COMMAND_TIMEOUT } from "./constants.ts"
import { failed, nomusicErrors } from "./errors.ts"

const BoolLike = Schema.Union([Schema.String, Schema.Boolean])

const Sink = Schema.Struct({ index: Schema.Int, name: Schema.String })
export type PlaybackSink = typeof Sink.Type

const Source = Schema.Struct({
  index: Schema.Int,
  name: Schema.String,
  properties: Schema.Struct({
    "node.name": Schema.optionalKey(Schema.String),
    "device.class": Schema.optionalKey(Schema.String),
  }),
})
export type PlaybackSource = typeof Source.Type

const Input = Schema.Struct({
  index: Schema.Int,
  sink: Schema.Int,
  properties: Schema.Struct({
    "node.name": Schema.optionalKey(Schema.String),
    "node.dont-move": Schema.optionalKey(BoolLike),
    "target.object": Schema.optionalKey(Schema.String),
  }),
})
export type PlaybackInput = typeof Input.Type

const SourceOutput = Schema.Struct({
  index: Schema.Int,
  source: Schema.Int,
  properties: Schema.Struct({
    "node.name": Schema.optionalKey(Schema.String),
    "media.role": Schema.optionalKey(Schema.String),
    "target.object": Schema.optionalKey(Schema.String),
    "stream.capture.sink": Schema.optionalKey(BoolLike),
  }),
})
export type PlaybackSourceOutput = typeof SourceOutput.Type

const decodeSinks = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Sink)))
const decodeSources = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Source)))
const decodeInputs = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Input)))
const decodeSourceOutputs = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(SourceOutput)))

export class Playback extends Context.Service<
  Playback,
  {
    readonly current: Effect.Effect<string, NomusicError>
    readonly sinks: Effect.Effect<ReadonlyArray<PlaybackSink>, NomusicError>
    readonly sources: Effect.Effect<ReadonlyArray<PlaybackSource>, NomusicError>
    readonly inputs: Effect.Effect<ReadonlyArray<PlaybackInput>, NomusicError>
    readonly sourceOutputs: Effect.Effect<ReadonlyArray<PlaybackSourceOutput>, NomusicError>
    readonly setDefault: (sink: string) => Effect.Effect<void, NomusicError>
    readonly move: (input: number, sink: string) => Effect.Effect<void, NomusicError>
  }
>()("nomusic/playback") {
  static readonly layer = Layer.effect(
    Playback,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const execute = Effect.fn("playback.run")(
        function* (command: string, ...args: Array<string>) {
          const handle = yield* spawner.spawn(
            ChildProcess.make("pactl", [command, ...args], { stdin: "ignore", forceKillAfter: COMMAND_TIMEOUT }),
          )
          const [out, err, code] = yield* Effect.all(
            [
              handle.stdout.pipe(Stream.decodeText, Stream.mkString),
              handle.stderr.pipe(Stream.decodeText, Stream.mkString),
              handle.exitCode,
            ],
            { concurrency: "unbounded" },
          )
          if (code !== 0) return yield* new NomusicError({ message: `pactl ${command}: ${String.trim(err)}` })
          return String.trim(out)
        },
        Effect.scoped,
        Effect.mapError(failed),
      )
      const run = (command: string, ...args: Array<string>) =>
        execute(command, ...args).pipe(
          Effect.timeoutOrElse({
            duration: COMMAND_TIMEOUT,
            orElse: () => Effect.fail(new NomusicError({ message: nomusicErrors.timeout(command) })),
          }),
        )

      return Playback.of({
        current: run("get-default-sink"),
        sinks: run("-f", "json", "list", "sinks").pipe(Effect.flatMap(decodeSinks), Effect.mapError(failed)),
        sources: run("-f", "json", "list", "sources").pipe(Effect.flatMap(decodeSources), Effect.mapError(failed)),
        inputs: run("-f", "json", "list", "sink-inputs").pipe(Effect.flatMap(decodeInputs), Effect.mapError(failed)),
        sourceOutputs: run("-f", "json", "list", "source-outputs").pipe(
          Effect.flatMap(decodeSourceOutputs),
          Effect.mapError(failed),
        ),
        setDefault: (sink) => run("set-default-sink", sink).pipe(Effect.asVoid),
        move: (input, sink) => run("move-sink-input", `${input}`, sink).pipe(Effect.asVoid),
      })
    }),
  )
}
