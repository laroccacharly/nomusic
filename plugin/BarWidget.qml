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

  readonly property bool isOn: previewOn || service.active
  readonly property string activeLabel: service.label !== "" ? service.label : "DeepFilterNet3"
  readonly property string activeError: service.error !== "" ? service.error : hotkey.lastError
  readonly property color foreground: bar && bar.foreground !== undefined ? bar.foreground : Commons.Color.popups.text
  readonly property color urgent: bar && bar.urgent !== undefined ? bar.urgent : Commons.Color.urgent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color hoverFill: bar ? Style.hoverFillFor(bar.foreground, Commons.Color.accent) : "transparent"

  function close() {
    popupOpen = false
  }

  function statusSummary() {
    if (!service.loaded && !previewOn) return strings.t("tooltip.offline")
    if (isOn) {
      return strings.t("tooltip.on").arg(activeLabel).arg(service.targetSink || "default")
    }
    return strings.t("tooltip.off").arg(activeLabel)
  }

  function tooltip() {
    var lines = [statusSummary()]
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
    function status(): string { return root.statusSummary() }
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
    contentWidth: popup.fittedContentWidth(Style.space(300))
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
          implicitWidth: toggleLabel.implicitWidth + Style.space(16)
          implicitHeight: toggleLabel.implicitHeight + Style.space(8)
          radius: height / 2
          color: toggleArea.containsMouse ? root.hoverFill : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, root.isOn ? 0.22 : 0.1)

          Text {
            id: toggleLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: service.busy ? strings.t("popup.switching") : (root.isOn ? strings.t("popup.turnOff") : strings.t("popup.turnOn"))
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
            required property int index
            readonly property var item: service.backends[index] || ({})
            readonly property bool selected: item.id === service.backend
            readonly property bool disabled: (item.reason || "") !== ""

            width: parent.width
            implicitHeight: backendLayout.implicitHeight + Style.space(10)
            radius: Style.space(6)
            color: backendArea.containsMouse && !disabled ? root.hoverFill : "transparent"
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
                text: selected ? Model.glyphs.check : ""
                color: Commons.Color.popups.text
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                Layout.preferredWidth: Style.space(16)
                horizontalAlignment: Text.AlignHCenter
              }

              ColumnLayout {
                Layout.fillWidth: true
                spacing: Style.space(2)

                Text {
                  textFormat: Text.PlainText
                  Layout.fillWidth: true
                  text: item.label || item.id || ""
                  color: Commons.Color.popups.text
                  font.family: Style.font.family
                  font.pixelSize: Style.font.body
                  elide: Text.ElideRight
                }

                Text {
                  textFormat: Text.PlainText
                  visible: text !== ""
                  Layout.fillWidth: true
                  text: item.reason || item.description || ""
                  color: disabled ? root.urgent : root.dim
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
              enabled: !disabled && !service.busy
              cursorShape: disabled ? Qt.ArrowCursor : Qt.PointingHandCursor
              onClicked: service.setBackend(item.id)
            }
          }
        }
      }
    }
  }
}
