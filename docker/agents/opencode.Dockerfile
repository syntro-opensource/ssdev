# syntax=docker/dockerfile:1

ARG BASE_IMAGE=ghcr.io/syntro-opensource/ssdev-agent-base:8.4-apache
FROM ${BASE_IMAGE}

LABEL org.opencontainers.image.source="https://github.com/syntro-opensource/ssdev"

ARG OPENCODE_VERSION=2.6.7

USER root
RUN npm install -g @opencode/cli@${OPENCODE_VERSION} \
 && npm cache clean --force \
 && chown -R agent:agent /home/agent

USER agent
RUN opencode --version
ENV SSDEV_AGENT_NAME=opencode
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/ssdev-agent-entrypoint"]
CMD ["opencode"]
