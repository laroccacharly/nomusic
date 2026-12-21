import { expect, test } from "bun:test"
import { createContext, runInContext } from "node:vm"
import { Effect, FileSystem, String } from "effect"
import { exec, runTest, toJson } from "./harness.ts"

interface Backend {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly reason: string
}

interface ParsedState {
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
  "({ TOGGLE_KEYS, TOGGLE_KEYCODE, TOGGLE_MODMASK, TOGGLE_DESCRIPTION, plain, parseState, command, toggleBindLua, hasToggleBind })",
  context,
)

test("plugin Model.js parses state, neutralizes markup, rejects invalid input, and builds argv commands", () => {
  const backends = [
    { id: "deepfilternet3", label: "<img src='https://example.invalid/tracker'>", description: "CPU", reason: "" },
    { id: "gpu-v1", label: "GPU", description: "CUDA", reason: "unavailable" },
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

  const withReason = model.parseState(toJson({ on: false, backend: "gpu-v1", targetSink: "", error: "", backends }))
  expect(withReason.loaded).toBe(true)
  expect(withReason.error).toBe("unavailable")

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
  }

  expect([...model.command("nomusic", "toggle")]).toEqual(["nomusic", "toggle"])
  expect([...model.command("nomusic", "on")]).toEqual(["nomusic", "on"])
  expect([...model.command("nomusic", "off")]).toEqual(["nomusic", "off"])
  expect([...model.command("nomusic", "backend", "gpu-v1")]).toEqual(["nomusic", "backend", "gpu-v1"])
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
