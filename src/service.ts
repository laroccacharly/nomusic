import { Array, Cause, Context, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Option, Semaphore } from "effect"
import * as JsonStore from "effect-lib/json-store"
import { BackendUnavailableError, NomusicError, type RecordingActiveError } from "#shared/errors"
import { type NomusicChange, NomusicState } from "#shared/state"
import type { Backend } from "./backend.ts"
import { VIRTUAL_SINK } from "./constants.ts"
import { nomusicErrors } from "./errors.ts"
import { Paths } from "./paths.ts"
import { Playback } from "./playback.ts"
import { Backends } from "./registry.ts"
import { requireNoRecording, restore, route } from "./routing.ts"

export type ChangeError = BackendUnavailableError | RecordingActiveError | NomusicError

const probe = (backends: Backends["Service"]) =>
  Effect.forEach(
    backends,
    ({ id, label, device, description, probe }) =>
      probe.pipe(Effect.map((reason) => ({ id, label, device, description, reason }))),
    { concurrency: "unbounded" },
  )

const failureMessage = (exit: Exit.Exit<never, NomusicError | RecordingActiveError>) => {
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return ""
  return exit.cause.pipe(
    Cause.findErrorOption,
    Option.match({
      onSome: (error) => {
        if (error._tag === "RecordingActiveError") return ""
        return error.message
      },
      onNone: () => Cause.pretty(exit.cause),
    }),
  )
}

const enabled = (change: NomusicChange, current: NomusicState) => {
  if (change.on === "toggle") return !current.on
  return change.on ?? current.on
}

export class Nomusic extends Context.Service<
  Nomusic,
  {
    readonly state: Effect.Effect<NomusicState>
    readonly set: (change: NomusicChange) => Effect.Effect<NomusicState, ChangeError>
  }
>()("nomusic/service/Nomusic") {
  static readonly layer = Layer.effect(
    Nomusic,
    Effect.gen(function* () {
      const backends = yield* Backends
      const audio = yield* Playback
      const scope = yield* Effect.scope
      const exclusive = (yield* Semaphore.make(1)).withPermits(1)
      const fs = yield* FileSystem.FileSystem
      const store = JsonStore.make((yield* Paths).statePath, NomusicState)
      const withFs = Effect.provideService(FileSystem.FileSystem, fs)
      const previous = yield* store.load.pipe(
        withFs,
        Effect.orElseSucceed(() => Option.none<NomusicState>()),
      )
      const saved = Option.getOrUndefined(previous)
      if (saved?.on === true && saved.targetSink !== "" && saved.targetSink !== VIRTUAL_SINK) {
        const current = yield* audio.current.pipe(Effect.orElseSucceed(() => ""))
        if (current === VIRTUAL_SINK) yield* restore(audio, saved.targetSink)
      }
      const selected = Array.findFirst(backends, (item) => item.id === saved?.backend).pipe(
        Option.getOrElse(() => backends[0]),
      )
      let current: NomusicState = {
        on: false,
        backend: selected.id,
        backends: yield* probe(backends),
        targetSink: "",
        error: "",
      }
      const publish = Effect.fn("Nomusic.publish")(function* (next: NomusicState) {
        current = next
        yield* store.save(next).pipe(withFs, Effect.catch(Effect.logError))
        return next
      })
      yield* publish(current)

      // The server owns the route. Interrupting joins all finalizers before a replacement graph starts.
      let stopChild = Effect.void
      const start = Effect.fn("Nomusic.start")(function* (backend: Backend, off: NomusicState) {
        const ready = yield* Deferred.make<NomusicState, NomusicError | RecordingActiveError>()
        const run = Effect.gen(function* () {
          const { targetSink, wait } = yield* route(backend, audio)
          const on = yield* publish({ ...off, on: true, targetSink })
          yield* Deferred.succeed(ready, on)
          const reason = yield* wait
          return yield* new NomusicError({ message: nomusicErrors.stopped(reason) })
        }).pipe(
          Effect.scoped,
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              const error = failureMessage(exit)
              yield* publish({ ...off, error })
              if (Exit.isFailure(exit)) yield* Deferred.failCause(ready, exit.cause)
              if (error !== "") yield* Effect.logError(error)
            }),
          ),
          Effect.ignore,
        )
        const child = yield* Effect.forkIn(run, scope, { uninterruptible: false })
        stopChild = Fiber.interrupt(child)
        return yield* Deferred.await(ready)
      })

      const apply = Effect.fn("Nomusic.apply")(function* (change: NomusicChange) {
        const id = change.backend ?? current.backend
        const found = Array.findFirst(backends, (item) => item.id === id)
        if (Option.isNone(found)) return yield* new BackendUnavailableError({ message: nomusicErrors.unavailable(id) })
        const on = enabled(change, current)
        if (on && current.on && current.backend === id) return current
        const choices = yield* probe(backends)
        const off: NomusicState = { on: false, backend: id, backends: choices, targetSink: "", error: "" }
        const unavailable = Array.findFirst(choices, (item) => item.id === id && item.reason !== "")
        if (on && Option.isSome(unavailable)) {
          yield* publish({ ...current, backends: choices })
          return yield* new BackendUnavailableError({ message: unavailable.value.reason })
        }
        if (current.on) yield* requireNoRecording(audio, [VIRTUAL_SINK, current.targetSink])
        yield* stopChild
        stopChild = Effect.void
        if (!on) return yield* publish(off)
        return yield* start(found.value, off)
      })

      return Nomusic.of({
        state: exclusive(Effect.sync(() => current)),
        set: (change) => apply(change).pipe(Effect.uninterruptible, exclusive),
      })
    }),
  )
}
