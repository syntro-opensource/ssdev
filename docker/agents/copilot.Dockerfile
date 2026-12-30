# syntax=docker/dockerfile:1

ARG BASE_IMAGE=ghcr.io/syntro-opensource/ssdev-agent-base:8.4-apache
FROM ${BASE_IMAGE}

LABEL org.opencontainers.image.source="https://github.com/syntro-opensource/ssdev"

ARG COPILOT_VERSION=1.0.129

USER root
COPY docker/agents/copilot/project.md /opt/ssdev/agent-instructions/copilot/project.md
COPY docker/agents/copilot/module.md /opt/ssdev/agent-instructions/copilot/module.md
RUN npm install -g @github/copilot@${COPILOT_VERSION} \
 && npm cache clean --force \
 && chown -R agent:agent /home/agent

USER agent
RUN copilot --version
ENV COPILOT_AUTO_UPDATE=false \
    SSDEV_AGENT_NAME=copilot
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/ssdev-agent-entrypoint"]
CMD ["copilot"]
