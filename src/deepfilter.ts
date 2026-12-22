import { Effect, FileSystem, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { Backend, Output } from "./backend.ts"
import { ATTENUATION_LIMIT, COMMAND_TIMEOUT, FILTER_OUTPUT, FILTER_RATE, FILTER_TARGET_PROP } from "./constants.ts"
import { failed, nomusicErrors } from "./errors.ts"
import { Paths } from "./paths.ts"

const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String))

export const deepFilterConfig = (plugin: string, output: Output) => `context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.* = support/libspa-support
}
context.modules = [
  { name = libpipewire-module-rt flags = [ ifexists nofail ] }
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-adapter }
  { name = libpipewire-module-filter-chain
    args = {
      node.description = ${quote(output.virtualSinkDescription)}
      media.name = ${quote(output.virtualSinkDescription)}
      filter.graph = {
        nodes = [
          {
            type = ladspa
            name = "DeepFilter Stereo"
            plugin = ${quote(plugin)}
            label = deep_filter_stereo
            control = { "Attenuation Limit (dB)" = ${ATTENUATION_LIMIT} }
          }
        ]
      }
      audio.rate = ${FILTER_RATE}
      audio.channels = 2
      audio.position = [ FL FR ]
      capture.props = {
        node.name = ${quote(output.virtualSinkName)}
        media.class = Audio/Sink
        ${FILTER_TARGET_PROP} = ${quote(output.targetSink)}
      }
      playback.props = {
        node.name = "${FILTER_OUTPUT}"
        media.class = Stream/Output/Audio
        target.object = ${quote(output.targetSink)}
        node.passive = true
        node.dont-fallback = true
        node.dont-reconnect = true
        node.dont-move = true
      }
    }
  }
]
`

export const deepFilter = Effect.gen(function* () {
  const paths = yield* Paths
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const probe = Effect.gen(function* () {
    if (Bun.which("pipewire") === null || Bun.which("pactl") === null) return nomusicErrors.missingTools
    if (!(yield* fs.exists(paths.deepFilterPlugin).pipe(Effect.orElseSucceed(() => false))))
      return nomusicErrors.missingPlugin(paths.deepFilterPlugin)
    return ""
  })

  const start = Effect.fn("deepFilter.start")(function* (output: Output) {
    yield* fs.makeDirectory(paths.runtimeDir, { recursive: true })
    const config = yield* fs.makeTempFileScoped({ directory: paths.runtimeDir, suffix: ".conf" })
    yield* fs.writeFileString(config, deepFilterConfig(paths.deepFilterPlugin, output))
    const handle = yield* spawner.spawn(
      ChildProcess.make("pipewire", ["-c", config], {
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
        forceKillAfter: COMMAND_TIMEOUT,
      }),
    )
    const wait = handle.exitCode.pipe(
      Effect.match({ onSuccess: (code) => `exit code ${code}`, onFailure: (error) => error.message }),
    )
    return { wait }
  }, Effect.mapError(failed))

  return {
    id: "deepfilternet3",
    label: "DeepFilterNet3",
    device: "cpu",
    description: "CPU speech enhancement for stereo playback. Low latency; music suppression varies with the mix.",
    probe,
    start,
  } satisfies Backend
})
