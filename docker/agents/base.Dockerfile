# syntax=docker/dockerfile:1

FROM composer:2 AS composer

FROM node:24-trixie-slim AS base

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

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
    php-cli \
    php-mbstring \
    php-xml \
    php-curl \
    php-zip \
    php-intl \
    php-gd \
    php-mysql \
    php-bcmath \
    php-sqlite3 \
    php-soap \
    python3 \
    python3-pip \
    python3-venv \
    python-is-python3 \
 && rm -rf /var/lib/apt/lists/*

COPY --from=composer /usr/bin/composer /usr/local/bin/composer

RUN curl -LsSf https://astral.sh/uv/0.14.0/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh \
 && uv --version \
 && uvx --version

RUN npm install -g playwright@1.66.1 \
 && playwright install --with-deps chromium \
 && chmod -R a+rX /ms-playwright \
 && npm cache clean --force

RUN groupmod -n agent node \
 && usermod -l agent -d /home/agent -m node \
 && mkdir -p /workspace \
 && chown agent:agent /workspace

USER agent
ENV HOME=/home/agent
WORKDIR /workspace

CMD ["bash"]
