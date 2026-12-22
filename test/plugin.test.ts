import { expect, test } from "bun:test"
import { createContext, runInContext } from "node:vm"
import { Effect, FileSystem, String } from "effect"
import { exec, runTest, toJson } from "./harness.ts"

interface Backend {
  readonly device: "cpu" | "gpu"
  readonly id: string
  readonly label: string
  readonly description: string
  readonly reason: string
}

interface ParsedState {
  readonly device: Backend["device"] | ""
  readonly loaded: boolean
  readonly on: boolean
  readonly backend: string
  readonly label: string
  readonly targetSink: string
  readonly error: string
  readonly backends: ReadonlyArray<Backend>
}

interface Model {
  readonly TOGGLE_KEYS: string
  readonly TOGGLE_KEYCODE: number
  readonly TOGGLE_MODMASK: number
  readonly TOGGLE_DESCRIPTION: string
  deviceBadge(device: string): string
  findBackend(backends: ReadonlyArray<Backend>, id: string): Backend | null
  plain(text: string): string
  parseState(text: string): ParsedState
  command(bin: string, action: string, backendId?: string): ReadonlyArray<string>
  toggleBindLua(shellBin: string): string
  hasToggleBind(bindsJson: string): boolean
}

const context = {}
createContext(context)
const script = await runTest(
  FileSystem.FileSystem.use((fs) => fs.readFileString(`${import.meta.dir}/../plugin/Model.js`)),
)
runInContext(script, context)
const model: Model = runInContext(
  "({ TOGGLE_KEYS, TOGGLE_KEYCODE, TOGGLE_MODMASK, TOGGLE_DESCRIPTION, deviceBadge, findBackend, plain, parseState, command, toggleBindLua, hasToggleBind })",
  context,
)

test("plugin selects the correct device and badge even when suppression is off", () => {
  const backends: ReadonlyArray<Backend> = [
    { id: "deepfilternet3", label: "DeepFilterNet3", device: "cpu", description: "Low latency", reason: "" },
    { id: "scnet-roformer", label: "SCNet-RoFormer", device: "gpu", description: "CUDA", reason: "" },
  ]
  for (const backend of backends) {
    const parsed = model.parseState(toJson({ on: false, backend: backend.id, backends }))
    expect(parsed.loaded).toBe(true)
    expect(parsed.on).toBe(false)
    expect(parsed.backends).toEqual(backends)
    expect(parsed.label).toBe(backend.label)
    expect(parsed.device).toBe(backend.device)
    expect(model.deviceBadge(parsed.device)).toBe(String.toUpperCase(backend.device))
    expect(model.findBackend(parsed.backends, backend.id)).toEqual(backend)
  }
  expect(model.findBackend(backends, "unknown")).toBeNull()
  expect(model.deviceBadge("")).toBe("")
  expect(model.deviceBadge("<gpu>")).toBe("")
})

test("plugin defaults missing or invalid device metadata to CPU", () => {
  const legacyCases = [
    [{ id: "legacy" }],
    [{ id: "legacy", device: null }],
    [{ id: "legacy", device: "GPU" }],
    [{ id: "legacy", device: "cuda" }],
    [{ id: "legacy", device: 1 }],
    [{ id: "legacy", device: ["gpu"] }],
  ]
  for (const backends of legacyCases) {
    const parsed = model.parseState(toJson({ on: true, backend: "legacy", backends }))
    expect(parsed.loaded).toBe(true)
    expect(parsed.device).toBe("cpu")
    expect(parsed.backends[0]?.device).toBe("cpu")
  }
})

test("plugin neutralizes markup in tooltip fields and rejects invalid state", () => {
  const backends = [
    { id: "deepfilternet3", label: "<img src='https://example.invalid/tracker'>", description: "CPU", reason: "" },
    { id: "scnet-roformer", label: "SCNet-RoFormer", device: "gpu", description: "CUDA", reason: "<unavailable>" },
    { id: "--help", label: "bad" },
  ]
  const parsed = model.parseState(
    toJson({ on: true, backend: "deepfilternet3", targetSink: "alsa_output.<bad>", error: "", backends }),
  )
  expect(parsed.loaded).toBe(true)
  expect(parsed.on).toBe(true)
  expect(parsed.backends).toHaveLength(2)
  expect(model.plain(parsed.label)).toBe("‹img src='https://example.invalid/tracker'›")
  expect(model.plain(parsed.targetSink)).toBe("alsa_output.‹bad›")

  const unavailable = { on: false, backend: "scnet-roformer", backends }
  const withReason = model.parseState(toJson(unavailable))
  expect(withReason.loaded).toBe(true)
  expect(model.plain(withReason.error)).toBe("‹unavailable›")
  const failed = model.parseState(toJson({ ...unavailable, error: "<b>GPU failed</b>" }))
  expect(model.plain(failed.error)).toBe("‹b›GPU failed‹/b›")

  for (const bad of [
    "",
    "{",
    String.repeat(70000)("x"),
    toJson({ on: true, backend: "unknown", backends }),
    toJson({ on: "true", backend: "deepfilternet3", backends }),
  ]) {
    const invalid = model.parseState(bad)
    expect(invalid.loaded).toBe(false)
    expect(invalid.on).toBe(false)
    expect(invalid.device).toBe("")
  }
})

test("plugin builds toggle and backend commands as argv", () => {
  expect([...model.command("nomusic", "toggle")]).toEqual(["nomusic", "toggle"])
  expect([...model.command("nomusic", "on")]).toEqual(["nomusic", "on"])
  expect([...model.command("nomusic", "off")]).toEqual(["nomusic", "off"])
  for (const id of ["scnet-roformer", "deepfilternet3"]) {
    expect([...model.command("nomusic", "backend", id)]).toEqual(["nomusic", "backend", id])
  }
  expect([...model.command("", "unknown")]).toEqual(["nomusic", "toggle"])
})

test("plugin Model.js detects the Ctrl+Alt+Num7 toggle bind and emits valid Hyprland Lua", () =>
  runTest(
    Effect.gen(function* () {
      expect(model.TOGGLE_KEYS).toBe("CTRL + ALT + code:79")
      expect(model.TOGGLE_KEYCODE).toBe(79)
      expect(model.TOGGLE_MODMASK).toBe(12)

      const matching = { description: model.TOGGLE_DESCRIPTION, keycode: 79, modmask: 12 }
      expect(model.hasToggleBind(toJson([matching]))).toBe(true)
      expect(model.hasToggleBind(toJson([{ ...matching, modmask: 4 }]))).toBe(false)
      expect(model.hasToggleBind(toJson([{ ...matching, keycode: 85 }]))).toBe(false)
      expect(model.hasToggleBind(toJson([{ ...matching, description: "Switch to workspace 7" }]))).toBe(false)
      expect(model.hasToggleBind("not json")).toBe(false)

      const luaHarness = `
        local unbinds, binds = {}, {}
        hl = {
          dsp = { exec_cmd = function(cmd) return { cmd = cmd } end },
          unbind = function(keys) unbinds[#unbinds + 1] = keys end,
          bind = function(keys, action, opts) binds[#binds + 1] = { keys = keys, cmd = action.cmd, desc = opts.description } end,
        }
        ${model.toggleBindLua("/usr/share/omarchy/bin/omarchy-shell")}
        print(unbinds[1])
        print(binds[1].keys .. "\\t" .. binds[1].cmd .. "\\t" .. binds[1].desc)
      `
      const ran = yield* exec("lua5.5", ["-e", luaHarness])
      expect(ran.code).toBe(0)
      expect(ran.err).toBe("")
      expect(ran.out).toBe(
        `CTRL + ALT + code:79\nCTRL + ALT + code:79\t/usr/share/omarchy/bin/omarchy-shell nomusic toggle\t${model.TOGGLE_DESCRIPTION}`,
      )
    }),
  ),
)
