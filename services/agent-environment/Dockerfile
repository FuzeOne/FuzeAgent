FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=Etc/UTC

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash ca-certificates coreutils curl findutils gawk git grep jq less \
        procps python3 python3-pip python3-venv sed tmux \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 agent \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /bin/bash agent \
    && mkdir -p /workspace /run/agent-tmux \
    && chown -R 10001:10001 /workspace /run/agent-tmux

USER 10001:10001
WORKDIR /workspace
ENV HOME=/workspace/.home \
    TMUX_TMPDIR=/run/agent-tmux

CMD ["sleep", "infinity"]
