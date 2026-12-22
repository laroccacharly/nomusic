import { NomusicError } from "#shared/errors"

export const nomusicErrors = {
  unavailable: (id: string) => `Unknown nomusic backend: ${id}`,
  missingPlugin: (path: string) => `Install deepfilternet-ladspa (missing ${path}).`,
  missingTools: "Install PipeWire and pactl to use nomusic.",
  missingGpuTools: "Install PipeWire, pactl, pw-cat, and uv to use the GPU backend.",
  missingGpu: "NVIDIA CUDA GPU unavailable (missing nvidia-smi or /dev/nvidiactl).",
  missingScript: (path: string) => `Missing GPU worker script (${path}).`,
  noTarget: "No default output to filter.",
  conflict: "nomusic already has a virtual output. Stop the other instance first.",
  startup: "nomusic did not start in time.",
  timeout: (command: string) => `pactl ${command} timed out.`,
  stopped: (message: string) => `nomusic stopped unexpectedly: ${message}`,
  recording: "Stop the active desktop recording before changing nomusic.",
  prepareFailed: (id: string, message: string) => `Failed to prepare ${id}: ${message}`,
}

export const failed = (error: { readonly message: string }) => new NomusicError({ message: error.message })
