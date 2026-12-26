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
    # Mirror Pi 1.11.0 argv dispatch over the user arguments only: Pi reads
    # --agent-dir and the management subcommand before generic parsing.
    agent_dir=${PI_CODING_AGENT_DIR-}
    no_approve=0
    management=0
    agent_dir_next=0
    for argument in "$@"; do
      if ((agent_dir_next)); then
        agent_dir=$argument
        agent_dir_next=0
        continue
      fi
      case $argument in
        --agent-dir) agent_dir_next=1 ;;
        --agent-dir=*) agent_dir=${argument#*=} ;;
        --no-approve|-na) no_approve=1 ;;
        --approve|-a) no_approve=0 ;;
        --) break ;;
        -*) ;;
        *)
          case $argument in
            install|remove|uninstall|update|list|config|auth|mcp) management=1 ;;
          esac
          break
          ;;
      esac
    done
    if [[ $agent == pi ]] && ((management)); then
      printf 'ssdev-agent: %s %s runs without the development context\n' "$agent" "$argument" >&2
    else
      if ! ctx=$(node "$start_js" "$agent"); then
        printf 'ssdev-agent: cannot deliver the ssdev development context; aborting %s\n' "$agent" >&2
        exit 1
      fi
      case $agent in
        pi)
          # Any --append-system-prompt disables Pi's own APPEND_SYSTEM
          # discovery (sources never combine), so re-add each existing file.
          if [[ -n $agent_dir && -f $agent_dir/APPEND_SYSTEM.md ]]; then
            set -- --append-system-prompt "$agent_dir/APPEND_SYSTEM.md" "$@"
          elif [[ -z $agent_dir && -n ${HOME-} && -f $HOME/.pi/agent/APPEND_SYSTEM.md ]]; then
            set -- --append-system-prompt "$HOME/.pi/agent/APPEND_SYSTEM.md" "$@"
          fi
          # Pi gates project-local files on trust; honour its explicit opt-out.
          # The persisted interactive trust state cannot be probed offline.
          if ((no_approve == 0)) && [[ -n ${SSDEV_PROJECT_DIR-} && -f $SSDEV_PROJECT_DIR/.pi/APPEND_SYSTEM.md ]]; then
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
