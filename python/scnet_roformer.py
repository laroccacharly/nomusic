# /// script
# requires-python = "==3.12.*"
# dependencies = ["huggingface-hub>=0.25", "onnxruntime-gpu[cuda,cudnn]==1.31.1", "numpy"]
# ///
"""Live stereo music/vocal separator for nomusic using SCNet-RoFormer on CUDA.

Captures 44.1 kHz f32 stereo PCM from a PipeWire virtual sink monitor via
`pw-cat --record`, isolates vocals on the GPU with overlapping 128-frame STFT
windows (~325 ms latency, raised-cosine crossfade), and plays the result to the
target hardware sink via `pw-cat --playback`.

Pass `--prepare` to download/verify the ONNX checkpoint and warm up CUDA.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import signal
import subprocess
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download

MODEL_REPO = "diarizeapp/scnet-roformer-vocal-onnx"
MODEL_REVISION = "1316cb80ce97ca715805a8566919b5b98da0db9f"
MODEL_FILENAME = "scnet_xl_b128f.fp16.onnx"
MODEL_SHA256 = "45e91768086348448a798fc9782201f89524409fb02a57ea02d08f2daddfa9f4"

SAMPLE_RATE = 44100
CHANNELS = 2
N_FFT = 4096
HOP = 1024
FRAMES = 128
FREQ_BINS = 2048
CHUNK_SAMPLES = (FRAMES - 1) * HOP  # 130,048 samples (~2.95 s context)

# Streaming OLA parameters (1 frame = 23.22 ms at 44.1 kHz):
# Algorithmic latency = (STEP_FRAMES + LOOKAHEAD_FRAMES) * HOP / SAMPLE_RATE ≈ 325 ms.
STEP_FRAMES = 10
LOOKAHEAD_FRAMES = 4
FADE_FRAMES = 4
SILENCE_THRESHOLD = 1e-6

WIN = np.hanning(N_FFT + 1)[:-1].astype(np.float32)
WIN2 = WIN * WIN
WIN_SUM = np.zeros((FRAMES - 1) * HOP + N_FFT, dtype=np.float32)
for _frame in range(FRAMES):
    _pos = _frame * HOP
    WIN_SUM[_pos : _pos + N_FFT] += WIN2
WIN_SUM = np.maximum(WIN_SUM, 1e-8)


def log(message: str) -> None:
    print(f"nomusic-gpu: {message}", file=sys.stderr, flush=True)


def verify_sha256(path: Path, expected: str) -> None:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while block := handle.read(1 << 20):
            digest.update(block)
    actual = digest.hexdigest()
    if actual != expected:
        raise RuntimeError(f"checksum mismatch for {path.name}: expected {expected}, got {actual}")


def ensure_model(cache_dir: Path | None) -> Path:
    kwargs: dict[str, object] = {"repo_id": MODEL_REPO, "filename": MODEL_FILENAME, "revision": MODEL_REVISION}
    if cache_dir is not None:
        cache_dir.mkdir(parents=True, exist_ok=True)
        kwargs["cache_dir"] = str(cache_dir)
    path = Path(hf_hub_download(**kwargs))
    verify_sha256(path, MODEL_SHA256)
    return path


def create_session(model_path: Path) -> ort.InferenceSession:
    ort.preload_dlls()
    options = ort.SessionOptions()
    options.log_severity_level = 3
    options.enable_mem_pattern = False
    options.enable_mem_reuse = True
    cuda_options = {
        "arena_extend_strategy": "kSameAsRequested",
        "cudnn_conv_algo_search": "HEURISTIC",
        "cudnn_conv_use_max_workspace": "0",
    }
    session = ort.InferenceSession(
        str(model_path),
        sess_options=options,
        providers=[("CUDAExecutionProvider", cuda_options)],
    )
    if "CUDAExecutionProvider" not in session.get_providers():
        raise RuntimeError("CUDAExecutionProvider is unavailable; check NVIDIA driver and CUDA libraries")
    return session


def infer_window(session: ort.InferenceSession, stereo: np.ndarray) -> np.ndarray:
    """Runs SCNet-RoFormer on a [2, CHUNK_SAMPLES] float32 window."""
    padded = np.pad(stereo, ((0, 0), (N_FFT // 2, N_FFT // 2)), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, N_FFT, axis=1)[:, ::HOP, :]
    spec = np.fft.rfft(frames * WIN[None, None, :], axis=-1)[:, :, :FREQ_BINS]

    model_input = np.empty((1, 4, FREQ_BINS, FRAMES), dtype=np.float32)
    model_input[0, 0] = spec[0].real.T
    model_input[0, 1] = spec[0].imag.T
    model_input[0, 2] = spec[1].real.T
    model_input[0, 3] = spec[1].imag.T

    output = session.run(None, {"input": model_input})[0][0]

    out_spec = np.zeros((2, FRAMES, N_FFT // 2 + 1), dtype=np.complex64)
    out_spec[0, :, :FREQ_BINS] = (output[0] + 1j * output[1]).T
    out_spec[1, :, :FREQ_BINS] = (output[2] + 1j * output[3]).T

    time_frames = np.fft.irfft(out_spec, n=N_FFT, axis=-1) * WIN[None, None, :]
    out_wav = np.zeros((2, WIN_SUM.shape[0]), dtype=np.float32)
    for idx in range(FRAMES):
        pos = idx * HOP
        out_wav[:, pos : pos + N_FFT] += time_frames[:, idx, :]
    out_wav /= WIN_SUM[None, :]
    return out_wav[:, N_FFT // 2 : N_FFT // 2 + CHUNK_SAMPLES]


class StreamingSeparator:
    def __init__(self, session: ort.InferenceSession) -> None:
        self.session = session
        self.ring = np.zeros((CHANNELS, CHUNK_SAMPLES), dtype=np.float32)
        self.step_samples = STEP_FRAMES * HOP
        self.lookahead_samples = LOOKAHEAD_FRAMES * HOP
        self.fade_samples = FADE_FRAMES * HOP
        self.emit_end = CHUNK_SAMPLES - self.lookahead_samples
        self.emit_start = self.emit_end - self.step_samples - self.fade_samples
        self.prev_tail = np.zeros((CHANNELS, self.fade_samples), dtype=np.float32)
        angles = np.linspace(0.0, np.pi, self.fade_samples, endpoint=False, dtype=np.float32)
        self.fade_in = (0.5 * (1.0 - np.cos(angles)))[None, :]
        self.fade_out = 1.0 - self.fade_in

    def process_step(self, step_stereo: np.ndarray) -> np.ndarray:
        """Consumes [2, step_samples] float32 and returns [2, step_samples] float32 vocals."""
        step = self.step_samples
        self.ring[:, :-step] = self.ring[:, step:]
        self.ring[:, -step:] = step_stereo

        if float(np.max(np.abs(self.ring))) < SILENCE_THRESHOLD:
            if float(np.max(np.abs(self.prev_tail))) < SILENCE_THRESHOLD:
                return np.zeros((CHANNELS, step), dtype=np.float32)
            seg = np.zeros((CHANNELS, step + self.fade_samples), dtype=np.float32)
        else:
            vocals = infer_window(self.session, self.ring)
            seg = vocals[:, self.emit_start : self.emit_end]

        head = self.prev_tail * self.fade_out + seg[:, : self.fade_samples] * self.fade_in
        body = seg[:, self.fade_samples : step]
        self.prev_tail = seg[:, step:].copy()
        out = np.concatenate([head, body], axis=1)
        np.clip(out, -1.0, 1.0, out=out)
        return out


def pipewire_quote(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return f'"{escaped}"'


def read_exact(stream, size: int) -> bytes | None:
    chunks = bytearray()
    while len(chunks) < size:
        piece = stream.read(size - len(chunks))
        if not piece:
            return None
        chunks.extend(piece)
    return bytes(chunks)


def terminate_children(children: list[subprocess.Popen[bytes]]) -> None:
    for proc in children:
        if proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass
    for proc in children:
        if proc.poll() is None:
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                try:
                    proc.kill()
                except OSError:
                    pass


def wait_for_sink(sink_name: str, timeout_s: float = 5.0) -> None:
    import time

    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        result = subprocess.run(
            ["pactl", "list", "short", "sinks"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
        )
        if result.returncode == 0:
            for line in result.stdout.splitlines():
                fields = line.split("\t")
                if len(fields) >= 2 and fields[1] == sink_name:
                    return
        time.sleep(0.05)
    raise RuntimeError(f"PipeWire virtual sink {sink_name!r} did not appear in time")


def run_stream(session: ort.InferenceSession, source: str, target: str, output_name: str, wait_stdin: bool) -> int:
    # Warm up CUDA kernels before signaling readiness so the audio route has no cold-start stall.
    infer_window(session, np.zeros((CHANNELS, CHUNK_SAMPLES), dtype=np.float32))
    print("READY", flush=True)

    if wait_stdin:
        line = sys.stdin.readline()
        if not line:
            return 0

    wait_for_sink(source)

    capture_props = (
        f"{{ stream.capture.sink=true node.name=\"nomusic-gpu-in\" "
        f"media.role=Filter node.dont-move=true node.dont-fallback=true "
        f"node.dont-reconnect=true }}"
    )
    playback_props = (
        f"{{ node.name={pipewire_quote(output_name)} media.role=Filter "
        f"node.dont-fallback=true node.dont-reconnect=true node.dont-move=true }}"
    )

    capture_cmd = [
        "pw-cat",
        "--record",
        "--raw",
        "--format",
        "f32",
        "--rate",
        str(SAMPLE_RATE),
        "--channels",
        str(CHANNELS),
        "--channel-map",
        "FL,FR",
        "--latency",
        "20ms",
        "--target",
        source,
        "-P",
        capture_props,
        "-",
    ]
    playback_cmd = [
        "pw-cat",
        "--playback",
        "--raw",
        "--format",
        "f32",
        "--rate",
        str(SAMPLE_RATE),
        "--channels",
        str(CHANNELS),
        "--channel-map",
        "FL,FR",
        "--latency",
        "20ms",
        "--target",
        target,
        "-P",
        playback_props,
        "-",
    ]

    children: list[subprocess.Popen[bytes]] = []
    stopping = False

    def handle_signal(_signum: int, _frame: object) -> None:
        nonlocal stopping
        stopping = True
        terminate_children(children)

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        capture = subprocess.Popen(capture_cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
        children.append(capture)
        playback = subprocess.Popen(playback_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
        children.append(playback)

        assert capture.stdout is not None
        assert playback.stdin is not None

        print("STREAMING", flush=True)

        separator = StreamingSeparator(session)
        step_bytes = separator.step_samples * CHANNELS * 4

        while not stopping:
            raw = read_exact(capture.stdout, step_bytes)
            if raw is None:
                if stopping:
                    return 0
                code = capture.poll()
                raise RuntimeError(f"PipeWire capture stream closed (exit {code})")
            interleaved = np.frombuffer(raw, dtype="<f4").reshape(separator.step_samples, CHANNELS)
            stereo_in = np.ascontiguousarray(interleaved.T, dtype=np.float32)
            stereo_out = separator.process_step(stereo_in)
            out_bytes = np.ascontiguousarray(stereo_out.T, dtype="<f4").tobytes()
            try:
                playback.stdin.write(out_bytes)
                playback.stdin.flush()
            except BrokenPipeError as error:
                if stopping:
                    return 0
                raise RuntimeError(f"PipeWire playback stream closed: {error}") from error
        return 0
    finally:
        terminate_children(children)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="SCNet-RoFormer CUDA live vocal separator for nomusic")
    parser.add_argument("--prepare", action="store_true", help="Download model, verify checksum, and test CUDA")
    parser.add_argument("--cache-dir", default=None, help="Hugging Face cache directory for the model")
    parser.add_argument("--source", default="nomusic-in", help="PipeWire virtual sink name to capture")
    parser.add_argument("--target", default="", help="PipeWire hardware sink name to play to")
    parser.add_argument("--output-name", default="nomusic-out", help="PipeWire playback stream node.name")
    parser.add_argument("--wait-stdin", action="store_true", help="Wait for a line on stdin after READY")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    cache_dir = Path(args.cache_dir) if args.cache_dir else None
    model_path = ensure_model(cache_dir)
    session = create_session(model_path)
    if args.prepare:
        infer_window(session, np.zeros((CHANNELS, CHUNK_SAMPLES), dtype=np.float32))
        log(f"prepared {MODEL_REPO}/{MODEL_FILENAME} on CUDA")
        return 0
    if not args.target:
        raise RuntimeError("--target is required outside --prepare")
    return run_stream(session, args.source, args.target, args.output_name, args.wait_stdin)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        log(str(exc))
        sys.exit(1)
