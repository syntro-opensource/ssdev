# syntax=docker/dockerfile:1

ARG SSDEV_HOST_IMAGE=ghcr.io/syntro-opensource/ssdev-host:8.4-apache
FROM ${SSDEV_HOST_IMAGE}

ENV PATH="${PATH}:/var/www/html/vendor/bin"

LABEL org.opencontainers.image.source="https://github.com/syntro-opensource/ssdev"

USER root

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# The host image runs Apache. Agents are CLI containers and must not inherit
# its process, healthcheck, or stop behavior.
ENTRYPOINT []
HEALTHCHECK NONE
STOPSIGNAL SIGTERM

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    wget \
    git \
    openssh-client \
    gnupg \
    unzip \
    zip \
    jq \
    make \
    ripgrep \
    procps \
    libstdc++6 \
    libgcc-s1 \
    xvfb \
    python3 \
    python3-pip \
    python3-venv \
    python-is-python3 \
 && rm -rf /var/lib/apt/lists/*

# NodeSource supports the Debian versions used by the PHP Apache images and
# provides Node 24/npm for both amd64 and arm64 without another base OS.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/* \
 && node --version \
 && npm --version

COPY commands/moduleProvisioning.php /opt/ssdev/moduleProvisioning.php
COPY commands/moduleConfig.js /opt/ssdev/moduleConfig.js
COPY docker/agents/ssdev.sh /usr/local/bin/ssdev
COPY docker/agents/ssdev.js /usr/local/bin/ssdev.js
COPY docker/agents/ssdev-update-module-deps.js /usr/local/bin/ssdev-update-module-deps
COPY docker/agents/agent-entrypoint.sh /usr/local/bin/ssdev-agent-entrypoint
COPY docker/agents/agent-context.js /usr/local/bin/ssdev-agent-context.js
COPY docker/agents/agent-config-copy.js /usr/local/bin/ssdev-agent-config-copy.js
COPY docker/agents/context-manifest.json /opt/ssdev/agent-instructions/context-manifest.json
RUN chmod 0755 /usr/local/bin/ssdev /usr/local/bin/ssdev-update-module-deps /usr/local/bin/ssdev-agent-entrypoint \
 && chmod 0644 /usr/local/bin/ssdev-agent-context.js /usr/local/bin/ssdev-agent-config-copy.js \
 && chmod 0644 /opt/ssdev/agent-instructions/context-manifest.json

RUN curl -LsSf https://astral.sh/uv/0.14.0/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh \
 && uv --version \
 && uvx --version

RUN npm install -g playwright@1.66.1 \
 && playwright install --with-deps chromium \
 && chmod -R a+rX /ms-playwright \
 && npm cache clean --force

ARG GH_VERSION=2.108.0
RUN set -eu; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64|arm64) ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    asset="gh_${GH_VERSION}_linux_${arch}.tar.gz"; \
    base="https://github.com/cli/cli/releases/download/v${GH_VERSION}"; \
    workdir="$(mktemp -d)"; \
    cd "$workdir"; \
    curl -fsSL --retry 5 --retry-all-errors -o "$asset" "${base}/${asset}"; \
    curl -fsSL --retry 5 --retry-all-errors -o checksums.txt "${base}/gh_${GH_VERSION}_checksums.txt"; \
    grep " ${asset}$" checksums.txt | sha256sum -c -; \
    tar -xzf "$asset" --strip-components=2 "gh_${GH_VERSION}_linux_${arch}/bin/gh"; \
    install -m 0755 gh /usr/local/bin/gh; \
    rm -rf "$workdir"; \
    gh --version

RUN groupadd --gid 1000 agent \
 && useradd --uid 1000 --gid 1000 --home-dir /home/agent --create-home --shell /bin/bash agent \
 && mkdir -p /workspace \
 && chown agent:agent /workspace

USER agent
ENV HOME=/home/agent
WORKDIR /workspace

CMD ["bash"]
