import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons as Commons
import "Model.js" as Model

// Follows nomusic through ~/.nomusic/run/state.json (no idle polling) and invokes the CLI for changes.
Item {
  id: root

  property var settings: ({})

  readonly property string nomusicHome: {
    var dir = Quickshell.env("NOMUSIC_HOME")
    return dir ? dir : Quickshell.env("HOME") + "/.nomusic"
  }
  readonly property string runtimeDir: {
    var dir = String(setting("runtimeDir", ""))
    return dir !== "" ? dir : nomusicHome + "/run"
  }
  readonly property string nomusicCommand: String(setting("command", "nomusic"))

  property var playback: Model.parseState("")
  readonly property bool loaded: playback.loaded
  readonly property bool active: playback.on
  readonly property string backend: playback.backend
  readonly property string label: playback.label
  readonly property string device: playback.device
  readonly property string targetSink: playback.targetSink
  readonly property var backends: playback.backends
  readonly property string error: lastError !== "" ? lastError : playback.error

  property string lastError: ""
  property string pendingBackend: ""
  readonly property bool busy: actionProcess.running

  function setting(name, fallback) {
    var value = settings ? settings[name] : undefined
    return value === undefined || value === null ? fallback : value
  }

  function reload() {
    stateFile.reload()
  }

  function run(action, backendId) {
    if (busy) return
    pendingBackend = action === "backend" ? backendId : ""
    lastError = ""
    actionProcess.command = Model.command(nomusicCommand, action, backendId)
    actionProcess.running = true
  }

  function toggle() {
    run("toggle")
  }

  function turnOn() {
    run("on")
  }

  function turnOff() {
    run("off")
  }

  function setBackend(id) {
    if (id !== "" && id !== backend) run("backend", id)
  }

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  FileView {
    id: stateFile
    path: root.runtimeDir + "/state.json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      root.playback = Model.parseState(text())
      if (root.playback.loaded && root.playback.error === "") root.lastError = ""
    }
    onLoadFailed: root.playback = Model.parseState("")
  }

  Process {
    id: actionProcess
    command: []
    stdout: StdioCollector { id: actionStdout; waitForEnd: true }
    stderr: StdioCollector { id: actionStderr; waitForEnd: true }
    onExited: function(exitCode) {
      root.pendingBackend = ""
      var out = String(actionStdout.text || "").trim()
      if (exitCode !== 0) {
        var err = String(actionStderr.text || out || strings.t("error.failed")).trim()
        root.lastError = err.replace(/^nomusic: /, "").split("\n").slice(-3).join(" ").slice(0, 240)
      } else {
        root.lastError = ""
      }
      stateFile.reload()
    }
  }
}
