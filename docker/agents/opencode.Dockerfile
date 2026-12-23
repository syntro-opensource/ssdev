# syntax=docker/dockerfile:1

ARG BASE_IMAGE=syntrocontainer/ssdev-agent-base:8.4-apache
FROM ${BASE_IMAGE}

ARG OPENCODE_VERSION=2.6.7

USER root
RUN npm install -g @opencode/cli@${OPENCODE_VERSION} \
 && npm cache clean --force \
 && chown -R agent:agent /home/agent

USER agent
RUN opencode --version
WORKDIR /workspace

CMD ["opencode"]
