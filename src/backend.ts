import type { Duration, Effect, Scope } from "effect"
import type { NomusicError } from "#shared/errors"
import type { BackendInfo } from "#shared/state"

export interface Output {
  readonly virtualSinkName: string
  readonly virtualSinkDescription: string
  readonly targetSink: string
}

// Expose an unprocessed stereo monitor at virtualSinkName and play only to targetSink.
// The scope owns the graph; wait completes only on unexpected exit.
export interface Backend extends Omit<BackendInfo, "reason"> {
  readonly startTimeout?: Duration.Duration
  readonly probe: Effect.Effect<string>
  readonly prepare?: Effect.Effect<void, NomusicError>
  readonly start: (output: Output) => Effect.Effect<{ readonly wait: Effect.Effect<string> }, NomusicError, Scope.Scope>
}
