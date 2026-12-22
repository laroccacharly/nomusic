import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { Array, ConfigProvider, Duration, Effect, FileSystem, Layer, Schedule, String } from "effect"
import { FetchHttpClient } from "effect/http"
import * as Portless from "effect-lib/portless"
import { testRegistry } from "effect-lib/portless/testing"
import { NomusicClient, NomusicState } from "#shared"
import { FILTER_OUTPUT, FILTER_TARGET_PROP, VIRTUAL_SINK } from "../src/constants.ts"
import { deepFilterConfig } from "../src/deepfilter.ts"
import { Paths } from "../src/paths.ts"
import { Backends } from "../src/registry.ts"
import { hasProductionCapture, isPinned, movable } from "../src/routing.ts"
import { nullSinkArgs } from "../src/scnet.ts"
import { serverLayer } from "../src/server.ts"
import { Nomusic } from "../src/service.ts"
import { fakePlayback } from "./fake-playback.ts"
import { exec, fromJson, runTest, toJson } from "./harness.ts"

const makeFakeServer = Effect.fn("test.makeFakeServer")(function* (options?: {
  readonly initialState?: NomusicState
  readonly initialCurrent?: string
}) {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "nomusic-test-" })
  const nomusicHome = `${root}/nomusic`
  const portlessDir = `${root}/portless`
  yield* fs.makeDirectory(`${nomusicHome}/run`, { recursive: true })
  yield* fs.makeDirectory(portlessDir, { recursive: true })
  if (options?.initialState !== undefined) {
    yield* fs.writeFileString(`${nomusicHome}/run/state.json`, toJson(options.initialState))
  }

  const playback = yield* fakePlayback
  if (options?.initialCurrent !== undefined) playback.setCurrent(options.initialCurrent)

  const pathsLayer = Layer.fresh(Paths.layer).pipe(
    Layer.provide(BunServices.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOMUSIC_HOME: nomusicHome } }))),
  )
  const serviceLayer = Layer.fresh(Nomusic.layer).pipe(
    Layer.provide(playback.layer),
    Layer.provide(pathsLayer),
    Layer.provide(BunServices.layer),
  )
  const { layer: registry } = testRegistry(portlessDir)
  const server = yield* Layer.build(
    serverLayer.pipe(Layer.provide(Layer.mergeAll(serviceLayer, registry)), Layer.provide(BunServices.layer)),
  )
  const { url } = yield* Portless.LocalServer.use(Effect.succeed).pipe(Effect.provide(server))
  const client = yield* NomusicClient.make(url).pipe(Effect.provide(FetchHttpClient.layer))

  return { root, nomusicHome, portlessDir, url, client, playback }
})

describe("nomusic", () => {
  test("the backend registry has stable, unique IDs and includes CPU and GPU backends", () =>
    runTest(
      Effect.gen(function* () {
        const registry = yield* Backends
        const ids = Array.map(registry, (item) => item.id)
        expect(ids).toEqual(["deepfilternet3", "scnet-roformer"])
        expect(Array.dedupe(ids)).toEqual(ids)
        expect(registry[0].device).toBe("cpu")
        expect(registry[1]?.device).toBe("gpu")
        for (const backend of registry) {
          expect(backend.id).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u)
          expect(backend.label.length).toBeGreaterThan(0)
          expect(backend.description.length).toBeGreaterThan(0)
        }
      }).pipe(Effect.provide(Backends.layer)),
    ))

  test("SCNet-RoFormer null sink args expose filter.target-sink and stereo 48 kHz monitor", () => {
    const args = nullSinkArgs({
      virtualSinkName: VIRTUAL_SINK,
      virtualSinkDescription: "nomusic",
      targetSink: 'speakers"\\test\n}',
    })
    expect(args).toContain("load-module")
    expect(args).toContain("module-null-sink")
    expect(args).toContain(`sink_name=${VIRTUAL_SINK}`)
    expect(args).toContain("rate=48000")
    expect(args).toContain("channels=2")
    expect(args).toContain("channel_map=front-left,front-right")
    expect(args).toContain(
      `sink_properties=device.description="nomusic" ${FILTER_TARGET_PROP}="speakers\\"\\\\test\\n}"`,
    )
  })

  test("DeepFilterNet3 exposes filter.target-sink on capture.props and pins playback.props", () =>
    runTest(
      Effect.gen(function* () {
        const paths = yield* Paths
        const config = deepFilterConfig(paths.deepFilterPlugin, {
          virtualSinkName: VIRTUAL_SINK,
          virtualSinkDescription: "nomusic",
          targetSink: 'speakers"\\test\n}',
        })
        expect(config).toContain('plugin = "/usr/lib/ladspa/libdeep_filter_ladspa.so"')
        expect(config).toContain("label = deep_filter_stereo")
        expect(config).toContain('"Attenuation Limit (dB)" = 100')
        expect(config).toContain("audio.rate = 48000")
        expect(config).toContain("audio.channels = 2")
        expect(config).toContain("audio.position = [ FL FR ]")
        const [capture, playback] = String.split(config, "playback.props")
        expect(capture).toContain(`node.name = "${VIRTUAL_SINK}"`)
        expect(capture).toContain("media.class = Audio/Sink")
        expect(capture).toContain(`${FILTER_TARGET_PROP} = "speakers\\"\\\\test\\n}"`)
        expect(capture).not.toContain("target.object")
        expect(playback).toContain(`node.name = "${FILTER_OUTPUT}"`)
        expect(playback).toContain("media.class = Stream/Output/Audio")
        expect(playback).toContain('target.object = "speakers\\"\\\\test\\n}"')
        expect(playback).toContain("node.passive = true")
        expect(playback).toContain("node.dont-fallback = true")
        expect(playback).toContain("node.dont-reconnect = true")
        expect(playback).toContain("node.dont-move = true")
      }),
    ))

  test("routing skips pinned streams and detects production monitor captures cleanly", () => {
    const inputs = [
      { index: 1, sink: 10, properties: { "node.name": "firefox" } },
      { index: 2, sink: 10, properties: { "node.name": FILTER_OUTPUT } },
      { index: 3, sink: 10, properties: { "node.name": "monitor-tool", "node.dont-move": "true" } },
      { index: 4, sink: 10, properties: { "node.name": "rig-out", "target.object": "speakers" } },
      { index: 5, sink: 10, properties: { "node.name": "moved-back", "target.object": VIRTUAL_SINK } },
      { index: 6, sink: 20, properties: { "node.name": "other-sink" } },
    ]
    expect(isPinned(inputs[0]!)).toBe(false)
    expect(isPinned(inputs[1]!)).toBe(true)
    expect(isPinned(inputs[2]!)).toBe(true)
    expect(isPinned(inputs[3]!)).toBe(true)
    expect(isPinned(inputs[4]!)).toBe(false)
    expect(Array.map(movable(inputs, 10), (item) => item.index)).toEqual([1, 5])

    const sinks = [
      { index: 10, name: "speakers" },
      { index: 20, name: "hdmi" },
      { index: 30, name: VIRTUAL_SINK },
    ]
    const sources = [
      { index: 10, name: "speakers.monitor", properties: { "node.name": "speakers", "device.class": "monitor" } },
      { index: 20, name: "hdmi.monitor", properties: { "node.name": "hdmi", "device.class": "monitor" } },
      {
        index: 30,
        name: `${VIRTUAL_SINK}.monitor`,
        properties: { "node.name": VIRTUAL_SINK, "device.class": "monitor" },
      },
    ]
    expect(
      hasProductionCapture(
        sinks,
        sources,
        [{ index: 1, source: 10, properties: { "media.role": "music" } }],
        ["speakers", VIRTUAL_SINK],
      ),
    ).toBe(false)
    expect(
      hasProductionCapture(
        sinks,
        sources,
        [{ index: 2, source: 20, properties: { "media.role": "Production" } }],
        ["speakers", VIRTUAL_SINK],
      ),
    ).toBe(false)
    expect(
      hasProductionCapture(
        sinks,
        sources,
        [{ index: 3, source: 30, properties: { "media.role": "production" } }],
        ["speakers", VIRTUAL_SINK],
      ),
    ).toBe(true)
    expect(
      hasProductionCapture(
        sinks,
        sources,
        [
          {
            index: 4,
            source: 99,
            properties: { "media.role": "Production", "stream.capture.sink": "true", "target.object": "speakers" },
          },
        ],
        ["speakers"],
      ),
    ).toBe(true)
  })

  test("CLI, HTTP API, and atomic state.json agree; only unpinned playback on the target moves", () =>
    runTest(
      Effect.gen(function* () {
        const fx = yield* makeFakeServer()
        const paths = yield* Paths
        const fs = yield* FileSystem.FileSystem
        const file = fs
          .readFileString(`${fx.nomusicHome}/run/state.json`)
          .pipe(Effect.map((text) => fromJson(NomusicState, text)))
        const cliEnv = { NOMUSIC_HOME: fx.nomusicHome, PORTLESS_DIR: fx.portlessDir }
        const cli = (...args: Array<string>) => exec("bun", [paths.cliPath, ...args], cliEnv)
        const api = fx.client.nomusic

        const initial = yield* api.state()
        expect(initial).toMatchObject({ on: false, backend: "one", targetSink: "" })
        const initialFile = yield* file
        expect(initialFile).toEqual(initial)

        const on = yield* cli("toggle", "--json")
        expect(on.code).toBe(0)
        const active = yield* api.state()
        expect(active).toMatchObject({ on: true, targetSink: "speakers" })
        expect(fromJson(NomusicState, on.out)).toEqual(active)
        const activeFile = yield* file
        expect(activeFile).toEqual(active)
        // Only input 11 moved; inputs 12 (target.object), 13 (nomusic-out), 14 (other sink), 16 (dont-move) stayed put.
        expect(fx.playback.calls).toEqual([
          `start one ${VIRTUAL_SINK} speakers`,
          `default ${VIRTUAL_SINK}`,
          `move 11 ${VIRTUAL_SINK}`,
        ])

        for (const backend of ["unknown", "missing"]) {
          const refused = yield* api.set({ payload: { backend } }).pipe(Effect.flip)
          expect(refused._tag).toBe("BackendUnavailableError")
          const retained = yield* api.state()
          expect(retained).toEqual(active)
        }

        fx.playback.addPlayer()
        const switched = yield* cli("backend", "two")
        expect(switched.code).toBe(0)
        const switchedFile = yield* file
        expect(switchedFile).toMatchObject({ on: true, backend: "two" })
        expect(fx.playback.calls.slice(3, 8)).toEqual([
          "default speakers",
          "move 11 speakers",
          "move 15 speakers",
          "stop",
          `start two ${VIRTUAL_SINK} speakers`,
        ])

        const off = yield* cli("off", "--json")
        expect(off.code).toBe(0)
        const stopped = fromJson(NomusicState, off.out)
        expect(stopped).toMatchObject({ on: false, backend: "two", targetSink: "" })
        const stoppedFile = yield* file
        expect(stoppedFile).toEqual(stopped)
        expect(Array.takeRight(fx.playback.calls, 4)).toEqual([
          "default speakers",
          "move 11 speakers",
          "move 15 speakers",
          "stop",
        ])

        const status = yield* cli("status", "--json")
        expect(status.code).toBe(0)
        expect(fromJson(NomusicState, status.out)).toEqual(stopped)

        const missing = yield* exec("bun", [paths.cliPath, "status"], {
          NOMUSIC_HOME: fx.nomusicHome,
          PORTLESS_DIR: `${fx.root}/no-server`,
        })
        expect(missing.code).toBe(1)
        expect(missing.err).toContain("nomusic server is not running")
      }),
    ))

  test("rolls back failed routing and refuses conflict with existing virtual sink", () =>
    runTest(
      Effect.gen(function* () {
        const fx = yield* makeFakeServer()
        const api = fx.client.nomusic
        fx.playback.failMove()
        const failed = yield* api.set({ payload: { on: true } }).pipe(Effect.flip)
        expect(failed._tag).toBe("NomusicError")
        expect(Array.takeRight(fx.playback.calls, 2)).toEqual(["default speakers", "stop"])
        const stopped = yield* api.state()
        expect(stopped).toMatchObject({ on: false, error: "move failed" })

        fx.playback.conflict()
        const conflict = yield* api.set({ payload: { on: true } }).pipe(Effect.flip)
        expect(conflict._tag).toBe("NomusicError")
        expect(fx.playback.calls).toHaveLength(5)
      }),
    ))

  test("restores default sink and streams on backend exit, server shutdown, and startup recovery", () =>
    runTest(
      Effect.gen(function* () {
        const calls = yield* Effect.gen(function* () {
          const fx = yield* makeFakeServer()
          yield* fx.client.nomusic.set({ payload: { on: true } })
          return fx.playback.calls
        }).pipe(Effect.scoped)
        expect(Array.takeRight(calls, 3)).toEqual(["default speakers", "move 11 speakers", "stop"])

        const fx = yield* makeFakeServer()
        yield* fx.client.nomusic.set({ payload: { on: true } })
        yield* fx.playback.crash
        const stopped = yield* fx.client.nomusic
          .state()
          .pipe(
            Effect.repeat({ while: (state) => state.on, schedule: Schedule.spaced(Duration.millis(10)), times: 100 }),
          )
        expect(stopped.on).toBe(false)
        expect(stopped.error).toContain("exit 1")
        expect(Array.takeRight(fx.playback.calls, 3)).toEqual(["default speakers", "move 11 speakers", "stop"])

        // Startup recovery when a previous run crashed leaving VIRTUAL_SINK as default.
        const recovered = yield* makeFakeServer({
          initialCurrent: VIRTUAL_SINK,
          initialState: { on: true, backend: "two", backends: [], targetSink: "speakers", error: "" },
        })
        expect(recovered.playback.calls).toEqual(["default speakers"])
        const recoveredState = yield* recovered.client.nomusic.state()
        expect(recoveredState).toMatchObject({ on: false, backend: "two", targetSink: "" })
      }),
    ))

  test("refuses toggling or switching backend while a Production stream captures the monitor", () =>
    runTest(
      Effect.gen(function* () {
        const fx = yield* makeFakeServer()
        const api = fx.client.nomusic

        // Recording on targetSink blocks turning on.
        fx.playback.setRecording("speakers")
        const blockedOn = yield* api.set({ payload: { on: true } }).pipe(Effect.flip)
        expect(blockedOn._tag).toBe("RecordingActiveError")
        expect(fx.playback.calls).toEqual([])

        // Recording on an unrelated sink (hdmi) does NOT block turning on speakers.
        fx.playback.setRecording("hdmi")
        const on = yield* api.set({ payload: { on: true } })
        expect(on.on).toBe(true)

        // Recording on nomusic-in monitor blocks turning off and switching backend.
        fx.playback.setRecording("virtual")
        const blockedOff = yield* api.set({ payload: { on: false } }).pipe(Effect.flip)
        expect(blockedOff._tag).toBe("RecordingActiveError")
        const blockedSwitch = yield* api.set({ payload: { backend: "two" } }).pipe(Effect.flip)
        expect(blockedSwitch._tag).toBe("RecordingActiveError")
        expect((yield* api.state()).on).toBe(true)

        // Recording on targetSink monitor also blocks turning off while active.
        fx.playback.setRecording("speakers")
        const blockedTarget = yield* api.set({ payload: { on: "toggle" } }).pipe(Effect.flip)
        expect(blockedTarget._tag).toBe("RecordingActiveError")

        // Once recording stops, turning off succeeds.
        fx.playback.setRecording("none")
        const off = yield* api.set({ payload: { on: false } })
        expect(off.on).toBe(false)
      }),
    ))
})
