# nomusic

Live music and background suppression for PipeWire headphone playback, with CPU (DeepFilterNet3) and GPU (SCNet-RoFormer CUDA) backends, a CLI, systemd user service, and Omarchy bar widget (toggle with Ctrl+Alt+Num7).

## Requirements

- Bun
- PipeWire (`pipewire`, `pactl`, `pw-cat`)
- CPU backend: `deepfilternet-ladspa` (`/usr/lib/ladspa/libdeep_filter_ladspa.so`)
- GPU backend (optional): NVIDIA CUDA GPU and `uv`

## Installation

```bash
bun install && bun run build && bun link
nomusic prepare
nomusic service install
nomusic plugin install --section right
```
