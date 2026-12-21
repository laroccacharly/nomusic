import QtQuick
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import "Model.js" as Model

// Keeps the Hyprland toggle hotkey bound on startup and across Hyprland reloads.
Item {
  id: root

  property Item owner: null
  property QtObject bar: null
  property string moduleName: "nomusic"
  property string lastError: ""
  property bool pendingReconcile: false

  readonly property string shellBin: (Quickshell.env("OMARCHY_PATH") || "/usr/share/omarchy") + "/bin/omarchy-shell"

  function isLeader() {
    if (!bar || typeof bar.moduleWidgets !== "function") return false
    var items = bar.moduleWidgets(moduleName)
    return items.length === 0 || items[0] === owner
  }

  function reconcile() {
    if (!isLeader()) return
    if (bindsProc.running || applyProc.running) {
      pendingReconcile = true
      return
    }
    pendingReconcile = false
    bindsProc.running = true
  }

  function finishReconcile() {
    if (!pendingReconcile) return
    pendingReconcile = false
    reconcile()
  }

  Component.onCompleted: Qt.callLater(reconcile)
  onBarChanged: if (bar) Qt.callLater(reconcile)

  Connections {
    target: Hyprland
    function onRawEvent(event) {
      if (event && String(event.name) === "configreloaded") root.reconcile()
    }
  }

  Process {
    id: bindsProc
    command: ["hyprctl", "binds", "-j"]
    stdout: StdioCollector { id: bindsOut; waitForEnd: true }
    onExited: function(exitCode) {
      if (exitCode !== 0 || Model.hasToggleBind(bindsOut.text)) {
        if (exitCode === 0) root.lastError = ""
        root.finishReconcile()
        return
      }
      applyProc.command = ["hyprctl", "eval", Model.toggleBindLua(root.shellBin)]
      applyProc.running = true
    }
  }

  Process {
    id: applyProc
    stdout: StdioCollector { id: applyOut; waitForEnd: true }
    onExited: function(exitCode) {
      var out = String(applyOut.text || "").trim()
      if (exitCode !== 0 || out !== "ok") {
        root.lastError = out || ("hyprctl eval exited " + exitCode)
      } else {
        root.lastError = ""
      }
      root.finishReconcile()
    }
  }
}
