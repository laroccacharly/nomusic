# nomusic

Live music and background suppression for PipeWire headphone playback, with a CLI, systemd user service, and Omarchy bar widget (toggle with Ctrl+Alt+Num7).

## Requirements

- Bun
- PipeWire (`pipewire`, `pactl`)
- `deepfilternet-ladspa` (`/usr/lib/ladspa/libdeep_filter_ladspa.so`)

## Installation

```bash
bun install && bun run build && bun link
nomusic service install
nomusic plugin install --section right
```
