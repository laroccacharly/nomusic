import { expect, test } from "bun:test"
import { createContext, runInContext } from "node:vm"
import { FileSystem, String } from "effect"
import { runTest, toJson } from "./harness.ts"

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
  plain(text: string): string
  parseState(text: string): ParsedState
  command(bin: string, action: string, backendId?: string): ReadonlyArray<string>
}

const context = {}
createContext(context)
const script = await runTest(
  FileSystem.FileSystem.use((fs) => fs.readFileString(`${import.meta.dir}/../plugin/Model.js`)),
)
runInContext(script, context)
const model: Model = runInContext("({ plain, parseState, command })", context)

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
