import QtQuick
import QtQuick.Layouts
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

BarWidget {
  id: root
  moduleName: "nomusic"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  property bool popupOpen: false
  property bool previewOn: false
  property string previewDevice: ""

  readonly property bool isOn: previewOn || service.active
  readonly property string activeLabel: {
    var device = previewOn && previewDevice !== "" ? previewDevice : service.device
    var label = service.label || service.backend
    if (!service.loaded || (previewOn && previewDevice !== "")) {
      device = device === "gpu" ? "gpu" : "cpu"
      label = strings.t(device === "gpu" ? "preview.gpu" : "preview.cpu")
    }
    return strings.t("backend.title").arg(label).arg(Model.deviceBadge(device))
  }
  readonly property string switchingText: {
    if (!service.busy) return ""
    var target = Model.findBackend(service.backends, service.pendingBackend)
    return target ? strings.t("popup.switchingTo").arg(target.label || target.id) : strings.t("popup.switching")
  }
  readonly property string activeError: service.error !== "" ? service.error : hotkey.lastError
  readonly property color foreground: bar && bar.foreground !== undefined ? bar.foreground : Commons.Color.popups.text
  readonly property color urgent: bar && bar.urgent !== undefined ? bar.urgent : Commons.Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color hoverFill: bar ? Style.hoverFillFor(bar.foreground, Commons.Color.accent) : "transparent"

  readonly property color selectedFill: bar ? Style.selectedFillFor(bar.foreground, Commons.Color.accent) : "transparent"

  function close() {
    popupOpen = false
  }

  function statusSummary() {
    if (!service.loaded && !previewOn) return strings.t("tooltip.offline")
    if (isOn) {
      return strings.t("tooltip.on").arg(activeLabel).arg(service.targetSink || strings.t("tooltip.default"))
    }
    return strings.t("tooltip.off").arg(activeLabel)
  }

  function tooltip() {
    var lines = [statusSummary()]
    if (service.busy) lines.push(switchingText)
    if (activeError !== "") lines.push(activeError)
    lines.push(strings.t("tooltip.hint"))
    return Model.plain(lines.join("\n"))
  }

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  Service {
    id: service
    settings: root.settings
  }

  Hotkey {
    id: hotkey
    owner: root
    bar: root.bar
    moduleName: root.moduleName
  }

  IpcHandler {
    target: "nomusic"
    function toggle(): void { service.toggle() }
    function on(): void { service.turnOn() }
    function off(): void { service.turnOff() }
    function status(): string { return Model.plain(root.statusSummary()) }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.isOn ? Model.glyphs.on : Model.glyphs.off
    active: root.isOn
    tooltipText: root.tooltip()
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) {
        service.reload()
        root.popupOpen = !root.popupOpen
      } else {
        service.toggle()
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(340))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Column {
      id: column
      width: parent.width
      spacing: Style.space(8)

      RowLayout {
        width: parent.width
        spacing: Style.space(8)

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: strings.t("title")
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.subtitle
          font.bold: true
          elide: Text.ElideRight
        }

        Rectangle {
          id: togglePill
          enabled: !service.busy
          opacity: enabled ? 1 : 0.55
          implicitWidth: toggleLabel.implicitWidth + Style.space(16)
          implicitHeight: toggleLabel.implicitHeight + Style.space(8)
          radius: height / 2
          color: toggleArea.containsMouse ? root.hoverFill : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, root.isOn ? 0.22 : 0.1)

          Text {
            id: toggleLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: root.isOn ? strings.t("popup.turnOff") : strings.t("popup.turnOn")
            color: root.isOn ? root.urgent : Commons.Color.popups.text
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
            font.bold: true
          }

          MouseArea {
            id: toggleArea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: service.toggle()
          }
        }
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        text: !service.loaded && !root.previewOn
          ? strings.t("status.offline")
          : (root.isOn ? strings.t("status.on").arg(root.activeLabel) : strings.t("status.off").arg(root.activeLabel))
        color: root.isOn ? root.urgent : root.dim
        font.family: Style.font.family
        font.pixelSize: Style.font.body
        elide: Text.ElideRight
      }

      Text {
        textFormat: Text.PlainText
        visible: service.busy
        width: parent.width
        text: root.switchingText
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        wrapMode: Text.Wrap
      }

      Text {
        textFormat: Text.PlainText
        visible: root.isOn && service.targetSink !== ""
        width: parent.width
        text: strings.t("popup.target").arg(service.targetSink)
        color: root.dim
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        elide: Text.ElideMiddle
      }

      Text {
        textFormat: Text.PlainText
        visible: root.activeError !== ""
        width: parent.width
        text: root.activeError
        color: root.urgent
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        wrapMode: Text.WrapAnywhere
      }

      Column {
        visible: service.backends.length > 0
        width: parent.width
        spacing: Style.space(4)

        Text {
          textFormat: Text.PlainText
          width: parent.width
          text: strings.t("popup.backends")
          color: root.dim
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          font.bold: true
        }

        Repeater {
          model: service.backends.length

          Rectangle {
            id: row
            required property int index
            readonly property bool pending: service.busy && service.pendingBackend === item.id
            readonly property var item: service.backends[index] || ({})
            readonly property bool selected: item.id === service.backend
            readonly property bool disabled: (item.reason || "") !== ""

            width: parent.width
            implicitHeight: backendLayout.implicitHeight + Style.space(10)
            radius: Style.space(6)
            color: selected ? root.selectedFill : (backendArea.containsMouse && !disabled ? root.hoverFill : "transparent")
            opacity: disabled ? 0.55 : 1

            RowLayout {
              id: backendLayout
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              anchors.leftMargin: Style.space(6)
              anchors.rightMargin: Style.space(6)
              spacing: Style.space(8)

              Text {
                textFormat: Text.PlainText
                text: row.pending ? strings.t("popup.pending") : (row.selected ? Model.glyphs.check : "")
                color: Commons.Color.popups.text
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                Layout.preferredWidth: Style.space(16)
                horizontalAlignment: Text.AlignHCenter
              }

              ColumnLayout {
                Layout.fillWidth: true
                spacing: Style.space(2)

                RowLayout {
                  Layout.fillWidth: true
                  spacing: Style.space(6)

                  Text {
                    textFormat: Text.PlainText
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.item.label || row.item.id || ""
                    color: Commons.Color.popups.text
                    font.family: Style.font.family
                    font.pixelSize: Style.font.body
                    font.bold: row.selected
                    elide: Text.ElideRight
                  }

                  Rectangle {
                    visible: badge.text !== ""
                    implicitWidth: badge.implicitWidth + Style.space(12)
                    implicitHeight: badge.implicitHeight + Style.space(4)
                    radius: height / 2
                    color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.14)

                    Text {
                      id: badge
                      textFormat: Text.PlainText
                      anchors.centerIn: parent
                      text: Model.deviceBadge(row.item.device)
                      color: Commons.Color.popups.text
                      font.family: Style.font.family
                      font.pixelSize: Style.font.caption
                      font.bold: true
                    }
                  }
                }

                Text {
                  textFormat: Text.PlainText
                  visible: text !== ""
                  Layout.fillWidth: true
                  text: row.item.description || ""
                  color: root.dim
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  wrapMode: Text.Wrap
                }

                Text {
                  textFormat: Text.PlainText
                  visible: row.disabled
                  Layout.fillWidth: true
                  text: row.item.reason || ""
                  color: root.urgent
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  wrapMode: Text.Wrap
                }
              }
            }

            MouseArea {
              id: backendArea
              anchors.fill: parent
              hoverEnabled: true
              enabled: !row.disabled && !row.selected && !service.busy
              cursorShape: Qt.PointingHandCursor
              onClicked: service.setBackend(row.item.id)
            }
          }
        }
      }
    }
  }
}
