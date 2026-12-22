import { Array, Deferred, Effect, Layer } from "effect"
import { NomusicError } from "#shared/errors"
import type { Backend } from "../src/backend.ts"
import { FILTER_OUTPUT, VIRTUAL_SINK } from "../src/constants.ts"
import { Playback, type PlaybackInput, type PlaybackSource, type PlaybackSourceOutput } from "../src/playback.ts"
import { Backends } from "../src/registry.ts"

const input = (
  index: number,
  name: string,
  sink = 1,
  extra: Partial<PlaybackInput["properties"]> = {},
): PlaybackInput => ({
  index,
  sink,
  properties: { "node.name": name, ...extra },
})

const monitorSource = (index: number, sinkName: string): PlaybackSource => ({
  index,
  name: `${sinkName}.monitor`,
  properties: { "node.name": sinkName, "device.class": "monitor" },
})

export const fakePlayback = Effect.gen(function* () {
  const crash = yield* Deferred.make<string>()
  const calls: Array<string> = []
  let current = "speakers"
  let running = false
  let inputs: Array<PlaybackInput> = [
    input(11, "browser"),
    input(12, "pinned-by-target", 1, { "target.object": "speakers" }),
    input(13, FILTER_OUTPUT),
    input(14, "music", 2),
    input(16, "pinned-dont-move", 1, { "node.dont-move": "true" }),
  ]
  let sourceOutputs: Array<PlaybackSourceOutput> = [
    { index: 201, source: 1, properties: { "node.name": "meter", "media.role": "music" } },
  ]
  let fail = false

  const playback = Layer.succeed(Playback, {
    current: Effect.sync(() => current),
    sinks: Effect.sync(() => {
      const sinks = [
        { index: 1, name: "speakers" },
        { index: 2, name: "hdmi" },
      ]
      if (running) sinks.push({ index: 3, name: VIRTUAL_SINK })
      return sinks
    }),
    sources: Effect.sync(() => {
      const sources: Array<PlaybackSource> = [monitorSource(1, "speakers"), monitorSource(2, "hdmi")]
      if (running) sources.push(monitorSource(3, VIRTUAL_SINK))
      return sources
    }),
    inputs: Effect.sync(() => inputs),
    sourceOutputs: Effect.sync(() => sourceOutputs),
    setDefault: (name) =>
      Effect.sync(() => {
        current = name
        calls.push(`default ${name}`)
      }),
    move: Effect.fn("fakePlayback.move")(function* (index: number, name: string) {
      calls.push(`move ${index} ${name}`)
      if (fail && name === VIRTUAL_SINK) return yield* new NomusicError({ message: "move failed" })
      let sink = 1
      if (name === VIRTUAL_SINK) sink = 3
      inputs = Array.map(inputs, (item) => {
        if (index === item.index) return { ...item, sink }
        return item
      })
    }),
  })

  const backend = (id: string, device: "cpu" | "gpu" = "cpu", reason = ""): Backend => ({
    id,
    label: id,
    device,
    description: "test",
    probe: Effect.succeed(reason),
    start: (output) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          calls.push(`start ${id} ${output.virtualSinkName} ${output.targetSink}`)
          running = true
          return { wait: Deferred.await(crash) }
        }),
        () =>
          Effect.sync(() => {
            running = false
            calls.push("stop")
          }),
      ),
  })

  const backends = Layer.succeed(Backends, [
    backend("one", "cpu"),
    backend("two", "gpu"),
    backend("missing", "gpu", "not installed"),
  ])

  return {
    layer: Layer.merge(playback, backends),
    calls,
    crash: Deferred.succeed(crash, "exit 1"),
    failMove: () => {
      fail = true
    },
    addPlayer: () => {
      inputs.push(input(15, "new", 3, { "target.object": VIRTUAL_SINK }))
    },
    conflict: () => {
      current = VIRTUAL_SINK
    },
    setCurrent: (sink: string) => {
      current = sink
    },
    setRecording: (sink: "none" | "speakers" | "hdmi" | "virtual") => {
      const base: Array<PlaybackSourceOutput> = [
        { index: 201, source: 1, properties: { "node.name": "meter", "media.role": "music" } },
      ]
      if (sink === "speakers") {
        base.push({
          index: 202,
          source: 1,
          properties: {
            "node.name": "crec-desktop",
            "media.role": "production",
            "stream.capture.sink": "true",
            "target.object": "speakers",
          },
        })
      } else if (sink === "hdmi") {
        base.push({
          index: 203,
          source: 2,
          properties: {
            "node.name": "crec-desktop",
            "media.role": "production",
            "stream.capture.sink": "true",
            "target.object": "hdmi",
          },
        })
      } else if (sink === "virtual") {
        base.push({
          index: 204,
          source: 3,
          properties: {
            "node.name": "crec-desktop",
            "media.role": "production",
            "stream.capture.sink": "true",
            "target.object": VIRTUAL_SINK,
          },
        })
      }
      sourceOutputs = base
    },
  }
})

export type FakePlayback = Effect.Success<typeof fakePlayback>
