# syntax=docker/dockerfile:1

ARG BASE_IMAGE=syntrocontainer/ssdev-agent-base:8.4-apache
FROM ${BASE_IMAGE}

ARG COPILOT_VERSION=1.0.129

USER root
RUN npm install -g @github/copilot@${COPILOT_VERSION} \
 && npm cache clean --force \
 && chown -R agent:agent /home/agent

USER agent
RUN copilot --version
ENV COPILOT_AUTO_UPDATE=false
WORKDIR /workspace

CMD ["copilot"]
