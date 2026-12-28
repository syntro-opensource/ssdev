# syntax=docker/dockerfile:1

ARG BASE_IMAGE=ghcr.io/syntro-opensource/ssdev-agent-base:8.4-apache
FROM ${BASE_IMAGE}

LABEL org.opencontainers.image.source="https://github.com/syntro-opensource/ssdev"

ARG PI_VERSION=1.11.0

USER root
COPY docker/agents/pi/project.md /opt/ssdev/agent-instructions/pi/project.md
COPY docker/agents/pi/module.md /opt/ssdev/agent-instructions/pi/module.md
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION} \
 && npm cache clean --force \
 && chown -R agent:agent /home/agent

USER agent
RUN pi --version
ENV PI_SKIP_VERSION_CHECK=1 \
    SSDEV_AGENT_NAME=pi
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/ssdev-agent-entrypoint"]
CMD ["pi"]
