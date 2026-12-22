// Pure helpers for the nomusic Omarchy bar widget. Loaded from QML and unit tests.

function isObject(value) {
  return !!value && typeof value === "object" && !(value instanceof Array)
}

function parseObject(text) {
  try {
    var raw = JSON.parse(String(text || ""))
    return isObject(raw) ? raw : null
  } catch (e) {
    return null
  }
}

// The bar's tooltip may use AutoText. Never pass markup to it.
function plain(text) {
  return String(text || "")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
}

function deviceBadge(device) {
  if (device === "gpu") return "GPU"
  if (device === "cpu") return "CPU"
  return ""
}

function findBackend(backends, id) {
  if (!(backends instanceof Array) || typeof id !== "string" || id === "") return null
  for (var i = 0; i < backends.length; i++) {
    if (backends[i] && backends[i].id === id) return backends[i]
  }
  return null
}

function parseState(text) {
  var empty = { loaded: false, on: false, backend: "", label: "", device: "", targetSink: "", error: "", backends: [] }
  if (typeof text !== "string" || text.length > 65536) return empty
  var raw = parseObject(text)
  if (!raw || typeof raw.on !== "boolean" || !(raw.backends instanceof Array) || raw.backends.length > 32) return empty
  var backends = []
  var selected = null
  for (var i = 0; i < raw.backends.length; i++) {
    var item = raw.backends[i]
    if (!isObject(item) || typeof item.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(item.id)) continue
    var backend = {
      id: item.id,
      device: item.device === "gpu" ? "gpu" : "cpu",
      label: typeof item.label === "string" ? item.label.slice(0, 100) : item.id,
      description: typeof item.description === "string" ? item.description.slice(0, 240) : "",
      reason: typeof item.reason === "string" ? item.reason.slice(0, 240) : "",
    }
    backends.push(backend)
    if (backend.id === raw.backend) selected = backend
  }
  if (selected === null) return empty
  var targetSink = typeof raw.targetSink === "string" ? raw.targetSink.slice(0, 240) : ""
  var error = typeof raw.error === "string" ? raw.error.slice(0, 240) : ""
  return {
    loaded: true,
    on: raw.on,
    backend: selected.id,
    label: selected.label,
    device: selected.device,
    targetSink: targetSink,
    error: error || selected.reason,
    backends: backends,
  }
}

function command(bin, action, backendId) {
  var executable = String(bin || "nomusic")
  if (action === "backend" && typeof backendId === "string" && backendId !== "") {
    return [executable, "backend", backendId]
  }
  if (action === "on" || action === "off" || action === "toggle") {
    return [executable, action]
  }
  return [executable, "toggle"]
}

// Ctrl + Alt + numpad 7 (evdev KEY_KP7 = 71, xkb = 79; CTRL = 4, ALT = 8).
var TOGGLE_KEYS = "CTRL + ALT + code:79"
var TOGGLE_KEYCODE = 79
var TOGGLE_MODMASK = 12
var TOGGLE_DESCRIPTION = "nomusic: toggle music suppression"

function toggleBindLua(shellBin) {
  var shell = String(shellBin || "omarchy-shell")
  var cmd = shell + " nomusic toggle"
  return (
    "hl.unbind(" +
    JSON.stringify(TOGGLE_KEYS) +
    ")\n" +
    "hl.bind(" +
    JSON.stringify(TOGGLE_KEYS) +
    ", hl.dsp.exec_cmd(" +
    JSON.stringify(cmd) +
    "), { description = " +
    JSON.stringify(TOGGLE_DESCRIPTION) +
    " })"
  )
}

function hasToggleBind(bindsJson) {
  try {
    var parsed = JSON.parse(String(bindsJson || "[]"))
    if (!(parsed instanceof Array)) return false
    for (var i = 0; i < parsed.length; i++) {
      var b = parsed[i]
      if (b && b.description === TOGGLE_DESCRIPTION && b.keycode === TOGGLE_KEYCODE && b.modmask === TOGGLE_MODMASK) {
        return true
      }
    }
    return false
  } catch (e) {
    return false
  }
}

// Nerd Font Material glyphs: music-off when suppressing music, headphones when idle.
var glyphs = {
  on: "\u{f075b}",
  off: "\u{f02cb}",
  check: "\u{f012c}",
}
