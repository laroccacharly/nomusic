import { BunServices } from "@effect/platform-bun"
import { Effect, Layer, Schema, type Scope, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Paths } from "../src/paths.ts"

export const TestServices = Paths.layer.pipe(Layer.provideMerge(BunServices.layer))
export type TestServices = Layer.Success<typeof TestServices>

export const runTest = <A, E>(body: Effect.Effect<A, E, TestServices | Scope.Scope>): Promise<A> =>
  body.pipe(Effect.scoped, Effect.provide(TestServices), Effect.runPromise)

export interface Ran {
  readonly code: number
  readonly out: string
  readonly err: string
}

export const exec = (
  command: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {},
): Effect.Effect<Ran, never, ChildProcessSpawner.ChildProcessSpawner> =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.spawn(ChildProcess.make(command, [...args], { env, extendEnv: true, stdin: "ignore" })).pipe(
      Effect.flatMap((handle) =>
        Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText, Stream.mkString),
            handle.stderr.pipe(Stream.decodeText, Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        ),
      ),
      Effect.map(([out, err, code]) => ({ code: Number(code), out: String.trim(out), err: String.trim(err) })),
      Effect.scoped,
    ),
  ).pipe(Effect.orDie)

export const toJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

export const fromJson = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  text: string,
): S["Type"] => Schema.decodeSync(Schema.fromJsonString(schema))(text)
