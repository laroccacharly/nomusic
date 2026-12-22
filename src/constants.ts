import { Duration } from "effect"

export const VIRTUAL_SINK = "nomusic-in"
export const VIRTUAL_DESCRIPTION = "nomusic"
export const FILTER_OUTPUT = "nomusic-out"
export const FILTER_TARGET_PROP = "filter.target-sink"
export const FILTER_RATE = 48000
export const ATTENUATION_LIMIT = 100
export const START_TIMEOUT = Duration.seconds(8)
export const GPU_START_TIMEOUT = Duration.minutes(5)
export const COMMAND_TIMEOUT = Duration.seconds(3)
export const NODE_RETRY = Duration.millis(50)
export const WORKER_READY_LINE = "READY"
export const NVIDIA_DEVICE_PATH = "/dev/nvidiactl"
export const SCNET_SCRIPT_NAME = "scnet_roformer.py"
