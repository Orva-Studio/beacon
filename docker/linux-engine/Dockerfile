# Spike: Beacon's engine on Linux (PLAN §16, renders on Linux). Debian's FFmpeg 7.1 stands in for Beacon's own
# build for now; x264 is there because a server never distributes the binary.
FROM debian:trixie

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl build-essential pkg-config cmake git \
      libavformat-dev libavcodec-dev libavutil-dev libswscale-dev ffmpeg \
      libvulkan1 mesa-vulkan-drivers vulkan-tools libasound2-dev \
      fontconfig fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.99.0
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://bun.sh/install | BUN_INSTALL=/opt/bun bash -s bun-v1.4.2
ENV PATH=/opt/bun/bin:$PATH

ENV BEACON_FFMPEG_LIB=/usr/lib/aarch64-linux-gnu BEACON_FFMPEG_INCLUDE=/usr/include/aarch64-linux-gnu \
    BEACON_TOOLS_DIR=/usr/bin CARGO_TARGET_DIR=/target
WORKDIR /beacon/packages/engine
