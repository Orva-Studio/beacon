"""Spike (PLAN §16, Beacon Cloud): Beacon on a Modal L4. Vulkan and NVENC on the GPU, where an export's time
goes (a profiled minute of 4K), and transcription with whisper.cpp on CUDA. The image is the
docker/linux-engine one on x86_64, plus CUDA and whisper.cpp.

    modal volume put beacon-spike-media <video.mp4> /long.mp4     (and <audio> /long.wav)
    modal run docker/modal/spike.py
"""

import pathlib
import subprocess
import tempfile

import modal

SRC = pathlib.Path(tempfile.gettempdir()) / "beacon-modal-src"

if modal.is_local():
    ROOT = pathlib.Path(__file__).resolve().parents[2]
    # The working tree as git sees it (uncommitted edits too): no node_modules, target or the Mac tool builds.
    subprocess.run(["rm", "-rf", str(SRC)], check=True)
    SRC.mkdir(parents=True)
    files = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-co", "--exclude-standard", "-z"], check=True, capture_output=True).stdout
    archive = subprocess.run(["tar", "-c", "-C", str(ROOT), "--null", "-T", "-"], input=files, check=True, capture_output=True).stdout
    subprocess.run(["tar", "-x", "-C", str(SRC)], input=archive, check=True)

CUDA = "/usr/local/cuda-13.5"
# The same whisper.cpp and model as the app (scripts/build-tools.ts, the transcript feature's resource).
WHISPER = "whisper.cpp-1.9.2"
WHISPER_URL = "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.2.tar.gz"
WHISPER_SHA = "a6abd064fcca8b85e794d205abf328c522e9451db43a3eadc178b883b7d0e9cd"
MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin"
MODEL_SHA = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"

image = (
    modal.Image.from_registry("debian:trixie", add_python="3.12")
    .apt_install(
        "ca-certificates", "curl", "build-essential", "pkg-config", "cmake", "git", "unzip",
        "libavformat-dev", "libavcodec-dev", "libavutil-dev", "libswscale-dev", "ffmpeg",
        "libvulkan1", "mesa-vulkan-drivers", "vulkan-tools", "libasound2-dev", "libegl1", "libgl1",
        "fontconfig", "fonts-dejavu-core", "pciutils",
    )
    .env({"RUSTUP_HOME": "/opt/rustup", "CARGO_HOME": "/opt/cargo"})
    .run_commands(
        "curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.99.0",
        "curl -fsSL https://bun.sh/install | BUN_INSTALL=/opt/bun bash -s bun-v1.4.2",
    )
    .run_commands(
        "curl -fsSLo /tmp/keyring.deb https://developer.download.nvidia.com/compute/cuda/repos/debian13/x86_64/cuda-keyring_1.1-1_all.deb"
        " && dpkg -i /tmp/keyring.deb && apt-get update"
        " && apt-get install -y --no-install-recommends cuda-nvcc-13-5 cuda-cudart-dev-13-5 libcublas-dev-13-5 cuda-driver-dev-13-5"
        " && rm -rf /var/lib/apt/lists/*",
        f"curl -fsSL {WHISPER_URL} -o /tmp/whisper.tgz && echo '{WHISPER_SHA}  /tmp/whisper.tgz' | sha256sum -c"
        f" && tar -xzf /tmp/whisper.tgz -C /opt && cd /opt/{WHISPER}"
        f" && cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_CUDA=ON"
        f" -DCMAKE_CUDA_ARCHITECTURES=89 -DCMAKE_CUDA_COMPILER={CUDA}/bin/nvcc -DWHISPER_BUILD_TESTS=OFF"
        " && cmake --build build -j --target whisper-cli",
        f"mkdir -p /opt/beacon-tools && ln -s /usr/bin/ffmpeg /usr/bin/ffprobe /opt/beacon-tools/ && cp /opt/{WHISPER}/build/bin/whisper-cli /opt/beacon-tools/",
        f"mkdir -p /opt/beacon-cache/models && curl -fsSL {MODEL_URL} -o /opt/beacon-cache/models/ggml-large-v3-turbo-q5_0.bin"
        f" && echo '{MODEL_SHA}  /opt/beacon-cache/models/ggml-large-v3-turbo-q5_0.bin' | sha256sum -c",
    )
    .env({
        "PATH": f"/opt/bun/bin:/opt/cargo/bin:{CUDA}/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "LD_LIBRARY_PATH": f"{CUDA}/lib64",
        "BEACON_FFMPEG_LIB": "/usr/lib/x86_64-linux-gnu",
        "BEACON_FFMPEG_INCLUDE": "/usr/include/x86_64-linux-gnu",
        "BEACON_TOOLS_DIR": "/opt/beacon-tools",
        "BEACON_CACHE_DIR": "/opt/beacon-cache",
        "CARGO_TARGET_DIR": "/target",
        "BEACON_WORKER_PATH": "/target/release/beacon-worker",
        "NVIDIA_DRIVER_CAPABILITIES": "all",
    })
    .add_local_dir(str(SRC), "/beacon", copy=True)
    .run_commands(
        "cd /beacon && bun install --frozen-lockfile --ignore-scripts",
        "cd /beacon/packages/engine && cargo build --release -p beacon-worker",
    )
)

app = modal.App("beacon-linux-spike", image=image)


def sh(cmd: str, timeout: int = 3600) -> str:
    r = subprocess.run(["bash", "-c", cmd], capture_output=True, text=True, timeout=timeout)
    return f"$ {cmd}\n{r.stdout}{r.stderr}(exit {r.returncode})\n"


media = modal.Volume.from_name("beacon-spike-media")

# The worker's stderr (BEACON_PROFILE's stage times) goes to a file: Beacon only reads it when a job fails.
WRAP = """#!/bin/bash
/target/release/beacon-worker "$@" 2> >(tee -a /tmp/worker.err >&2)
"""


@app.function(gpu="L4", cpu=4, memory=16384, timeout=3 * 3600, volumes={"/media": media})
def probe(transcribe: bool = True) -> dict:
    pathlib.Path("/tmp/worker.sh").write_text(WRAP)
    pathlib.Path("/tmp/worker.sh").chmod(0o755)
    spike = "cd /beacon && BEACON_PROFILE=1 BEACON_WORKER_PATH=/tmp/worker.sh bun scripts/linux-export-spike.ts"
    keep = "2>&1 | grep -E '^ok|transcript|times|Error|error' | tail -12"
    log = [
        sh("nvidia-smi --query-gpu=name,driver_version --format=csv; nproc"),
        sh(f"/opt/beacon-tools/whisper-cli --help 2>&1 | head -3; ldd /opt/beacon-tools/whisper-cli | grep -iE 'cuda|cublas|not found'"),
        # A minute of the 4K take: where an export's time goes.
        sh("ffmpeg -v error -y -t 60 -i /media/long.mp4 -c copy /tmp/min.mp4"),
        sh("ffmpeg -hide_banner -benchmark -t 60 -i /tmp/min.mp4 -f null - 2>&1 | grep -E 'bench|speed' | tail -2"),
        sh("ffmpeg -hide_banner -benchmark -hwaccel cuda -t 60 -i /tmp/min.mp4 -f null - 2>&1 | grep -E 'bench|speed' | tail -2"),
        sh(f"{spike} /tmp/min.mp4 /tmp/min-look.mp4 {keep}"),
        sh("grep profile /tmp/worker.err; rm -f /tmp/worker.err"),
        sh(f"{spike} /tmp/min.mp4 /tmp/min-plain.mp4 --no-look {keep}"),
        sh("grep profile /tmp/worker.err; rm -f /tmp/worker.err"),
        sh(f"{spike} /media/long.mp4 /tmp/long-look.mp4 {keep}", timeout=3 * 3600),
        sh("grep profile /tmp/worker.err"),
        sh("ffmpeg -v error -y -ss 600 -i /tmp/long-look.mp4 -frames:v 1 /tmp/long-look.png; ls -la /tmp/long-look.mp4"),
        # The take's microphone, through Beacon's transcript job (whisper-cli on CUDA).
        sh(f"{spike} /media/long.wav /tmp/unused.mp4 --no-look --transcribe --no-export {keep}", timeout=3 * 3600) if transcribe else "",
        sh("nvidia-smi --query-gpu=memory.used --format=csv"),
    ]
    png = pathlib.Path("/tmp/long-look.png")
    return {"log": "\n".join(log), "png": png.read_bytes() if png.exists() else b""}


@app.local_entrypoint()
def main(transcribe: bool = True):
    r = probe.remote(transcribe)
    print(r["log"])
    if r["png"]:
        pathlib.Path("/tmp/beacon-modal-long-10min.png").write_bytes(r["png"])
