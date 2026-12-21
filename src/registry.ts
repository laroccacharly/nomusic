import { Context, Effect, Layer } from "effect"
import type { Backend } from "./backend.ts"
import { deepFilter } from "./deepfilter.ts"

// The first entry is the default. Both the CLI and the widget discover the rest from the server.
export class Backends extends Context.Service<Backends, readonly [Backend, ...Array<Backend>]>()(
  "nomusic/registry/Backends",
) {
  static readonly layer = Layer.effect(Backends, Effect.all([deepFilter], { concurrency: 1 }))
}
