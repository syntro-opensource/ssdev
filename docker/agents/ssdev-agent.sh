#!/usr/bin/env bash

# Compose entrypoint that prepares the ssdev-generated development context,
# then replaces itself with the requested coding agent CLI. Generation or
# installation failures abort the start with a non-zero exit code.

start_js=${SSDEV_AGENT_START_JS:-/opt/ssdev/agents/agentStart.js}
agent=${1:-}

if [[ -z $agent ]]; then
  printf 'ssdev-agent: missing agent command\n' >&2
  exit 1
fi
shift

case $agent in
  pi|copilot|opencode)
    # Pi subcommands manage extensions and credentials; a prepended option
    # flag would stop them being recognised, so they run without the context.
    if [[ $agent == pi && ${1-} =~ ^(install|remove|uninstall|update|list|config|auth|mcp)$ ]]; then
      printf 'ssdev-agent: %s %s runs without the development context\n' "$agent" "$1" >&2
    else
      if ! ctx=$(node "$start_js" "$agent"); then
        printf 'ssdev-agent: cannot deliver the ssdev development context; aborting %s\n' "$agent" >&2
        exit 1
      fi
      case $agent in
        pi)
          # Pi replaces (never combines) APPEND_SYSTEM sources, so forward a
          # project .pi/APPEND_SYSTEM.md as a second append to preserve it.
          if [[ -n ${SSDEV_PROJECT_DIR-} && -f $SSDEV_PROJECT_DIR/.pi/APPEND_SYSTEM.md ]]; then
            set -- --append-system-prompt "$SSDEV_PROJECT_DIR/.pi/APPEND_SYSTEM.md" "$@"
          fi
          set -- --append-system-prompt "$ctx" "$@"
          ;;
        copilot) export COPILOT_CUSTOM_INSTRUCTIONS_DIRS="$ctx" ;;
        opencode) export OPENCODE_CONFIG="$ctx" ;;
      esac
    fi
    ;;
esac

exec -- "$agent" "$@"
