import { Array, Console, Effect, Layer, Option, Schema, String } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { pluginCommand } from "effect-lib/omarchy-plugin"
import * as Portless from "effect-lib/portless"
import * as Systemd from "effect-lib/systemd"
import { SERVICE_NAME } from "#shared/constants"
import { BackendUnavailableError } from "#shared/errors"
import { type NomusicChange, NomusicState } from "#shared/state"
import { serverClient } from "./client.ts"
import { nomusicErrors } from "./errors.ts"
import { Paths } from "./paths.ts"
import { Playback } from "./playback.ts"
import { Backends } from "./registry.ts"
import { serverLayer } from "./server.ts"
import { Nomusic } from "./service.ts"

const encode = Schema.encodeEffect(Schema.fromJsonString(NomusicState))
const json = Flag.Boolean("json").pipe(
  Flag.withDescription("Print playback state and available backends as JSON"),
  Flag.withDefault(false),
)

const describe = (state: NomusicState) => {
  let status = "off"
  if (state.on) status = `on → ${state.targetSink}`
  const lines = [`nomusic: ${status} (${state.backend})`]
  if (state.error !== "") lines.push(state.error)
  for (const backend of state.backends) {
    const tag = String.toUpperCase(backend.device)
    lines.push(`  ${backend.id}  ${backend.label} [${tag}] — ${backend.reason || backend.description}`)
  }
  return Array.join(lines, "\n")
}

const print = (state: NomusicState, asJson: boolean) => {
  if (asJson) return encode(state).pipe(Effect.flatMap(Console.log))
  return Console.log(describe(state))
}

const showStatus = (flags: { readonly json: boolean }) =>
  serverClient.pipe(
    Effect.flatMap((client) => client.nomusic.state()),
    Effect.flatMap((state) => print(state, flags.json)),
  )

const applyChange = (payload: NomusicChange, asJson: boolean) =>
  serverClient.pipe(
    Effect.flatMap((client) => client.nomusic.set({ payload })),
    Effect.flatMap((state) => print(state, asJson)),
  )

const switchCommand = (name: string, on: boolean | "toggle", description: string) =>
  Command.make(name, { json }, (flags) => applyChange({ on }, flags.json)).pipe(Command.withDescription(description))

const backendCommand = Command.make(
  "backend",
  { id: Argument.String("ID").pipe(Argument.withDescription("Backend identifier")), json },
  (flags) => applyChange({ backend: flags.id }, flags.json),
).pipe(Command.withDescription("Select the suppression backend, switching immediately if active."))

const prepareCommand = Command.make(
  "prepare",
  {
    id: Argument.String("ID").pipe(
      Argument.withDescription("Backend identifier to prepare (defaults to all preparable backends)"),
      Argument.optional,
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const registry = yield* Backends
      const targets = Option.match(flags.id, {
        onNone: () => Effect.succeed(Array.filter(registry, (item) => item.prepare !== undefined)),
        onSome: (id) =>
          Array.findFirst(registry, (item) => item.id === id).pipe(
            Option.match({
              onNone: () => Effect.fail(new BackendUnavailableError({ message: nomusicErrors.unavailable(id) })),
              onSome: (item) => Effect.succeed([item]),
            }),
          ),
      })
      for (const backend of yield* targets) {
        const reason = yield* backend.probe
        if (reason !== "") return yield* new BackendUnavailableError({ message: reason })
        if (backend.prepare !== undefined) {
          yield* Console.log(`Preparing ${backend.label} (${backend.id})…`)
          yield* backend.prepare
        }
        yield* Console.log(`${backend.label} (${backend.id}) is ready.`)
      }
    }),
).pipe(Command.withDescription("Download and warm up a backend's runtime and model weights."))

const liveServices = Nomusic.layer.pipe(Layer.provide(Layer.mergeAll(Playback.layer, Backends.layer)))
const liveServerLayer = serverLayer.pipe(Layer.provide(Layer.mergeAll(liveServices, Portless.registryLayer())))
const serve = Layer.launch(liveServerLayer)

const serviceCommand = Systemd.serviceCommand({
  name: SERVICE_NAME,
  description: "nomusic live playback music suppression service",
  run: serve,
  restartSec: 5,
  wantedBy: "graphical-session.target",
  extra: { unit: { After: "graphical-session.target pipewire.service", PartOf: "graphical-session.target" } },
})

const plugin = pluginCommand(Paths.useSync((paths) => ({ root: paths.pluginDir })))

export const nomusicCommand = Command.make("nomusic", { json }, showStatus).pipe(
  Command.withDescription("Suppress music and background noise in live headphone playback via PipeWire."),
  Command.withSubcommands([
    Command.make("status", { json }, showStatus).pipe(
      Command.withDescription("Show suppression status and available backends."),
    ),
    switchCommand("on", true, "Enable live music suppression."),
    switchCommand("off", false, "Disable live music suppression and restore direct playback."),
    switchCommand("toggle", "toggle", "Toggle live music suppression on or off."),
    backendCommand,
    prepareCommand,
    serviceCommand,
    plugin,
  ]),
)
