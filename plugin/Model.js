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

function parseState(text) {
  var empty = { loaded: false, on: false, backend: "", label: "", targetSink: "", error: "", backends: [] }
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

// Nerd Font Material glyphs: music-off when suppressing music, headphones when idle.
var glyphs = {
  on: "\u{f075b}",
  off: "\u{f02cb}",
  check: "\u{f012c}",
}
