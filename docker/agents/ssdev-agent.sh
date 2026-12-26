#!/usr/bin/env bash

# Compose entrypoint that writes the ssdev-generated development context
# exactly once, then replaces itself with the requested coding agent CLI.

start_js=${SSDEV_AGENT_START_JS:-/opt/ssdev/agents/agentStart.js}
agent=${1:-}

if [[ -z $agent ]]; then
  printf 'ssdev-agent: missing agent command\n' >&2
  exit 1
fi
shift

case $agent in
  copilot)
    ctx_dir=$(node "$start_js" copilot) || ctx_dir=
    if [[ -n $ctx_dir ]]; then
      export COPILOT_CUSTOM_INSTRUCTIONS_DIRS="$ctx_dir"
    fi
    ;;
  pi|opencode)
    node "$start_js" "$agent" || true
    ;;
esac

exec -- "$agent" "$@"
