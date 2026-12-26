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

expand_tilde() {
  case $1 in
    '~') printf '%s' "${HOME-}" ;;
    '~/'*) printf '%s%s' "${HOME-}" "${1:1}" ;;
    *) printf '%s' "$1" ;;
  esac
}

case $agent in
  pi|copilot|opencode)
    # Two-phase mirror of Pi 1.11.0 (cli/agent-dir-arg.ts + cli/args.ts):
    # 1) remove every "--agent-dir <dir>" pair before the first "--"; a
    #    management subcommand must be the first remaining token.
    # 2) parseArgs consumes values of value-taking options across the whole
    #    pre-"--" region, including after message tokens.
    value_opts=' --mode --provider --model --api-key --system-prompt --append-system-prompt --name -n --session --session-id --fork --session-dir --models --tools -t --exclude-tools --thinking --export --extension -e --skill --prompt-template --theme --agent-dir '
    args=("$@")
    rest=()
    agent_dir=
    in_messages=0
    for ((index = 0; index < ${#args[@]}; index++)); do
      argument=${args[index]}
      if ((in_messages)); then
        rest+=("$argument")
        continue
      fi
      if [[ $argument == -- ]]; then
        in_messages=1
        rest+=("$argument")
        continue
      fi
      if [[ $argument == --agent-dir ]]; then
        if ((index + 1 < ${#args[@]})); then
          agent_dir=${args[index + 1]}
          index=$((index + 1))
        fi
        continue
      fi
      rest+=("$argument")
    done

    management=0
    if (( ${#rest[@]} > 0 )); then
      case ${rest[0]} in
        install|remove|uninstall|update|list|config|auth|mcp) management=1 ;;
      esac
    fi

    approve=1
    skip_next=0
    in_messages=0
    for ((index = 0; index < ${#rest[@]}; index++)); do
      if ((skip_next)); then
        skip_next=0
        continue
      fi
      argument=${rest[index]}
      if ((in_messages)); then
        continue
      fi
      if [[ $argument == -- ]]; then
        in_messages=1
        continue
      fi
      case $argument in
        --approve|-a) approve=1 ;;
        --no-approve|-na) approve=0 ;;
        --print|-p)
          if ((index + 1 < ${#rest[@]})); then
            next=${rest[index + 1]}
            if [[ $next != @* && ($next != -* || $next == ---*) ]]; then
              skip_next=1
            fi
          fi
          ;;
        --mode|--use-theme)
          if ((index + 1 < ${#rest[@]})) && [[ ${rest[index + 1]} != -* ]]; then
            skip_next=1
          fi
          ;;
        *)
          if [[ $value_opts == *" $argument "* ]] && ((index + 1 < ${#rest[@]})); then
            skip_next=1
          fi
          ;;
      esac
    done

    if [[ $agent == pi ]] && ((management)); then
      printf 'ssdev-agent: %s %s runs without the development context\n' "$agent" "${rest[0]}" >&2
    else
      if ! ctx=$(node "$start_js" "$agent"); then
        printf 'ssdev-agent: cannot deliver the ssdev development context; aborting %s\n' "$agent" >&2
        exit 1
      fi
      case $agent in
        pi)
          # Any --append-system-prompt disables Pi's own APPEND_SYSTEM
          # discovery (sources never combine), so re-add each existing file.
          if [[ -n $agent_dir ]]; then
            global_base=$(expand_tilde "$agent_dir")
          elif [[ -n ${PI_CODING_AGENT_DIR-} ]]; then
            global_base=$(expand_tilde "$PI_CODING_AGENT_DIR")
          elif [[ -n ${HOME-} ]]; then
            global_base=$HOME/.pi/agent
          else
            global_base=
          fi
          if [[ -n $global_base && -f $global_base/APPEND_SYSTEM.md ]]; then
            set -- --append-system-prompt "$global_base/APPEND_SYSTEM.md" "$@"
          fi
          # Pi gates project-local files on trust; honour its explicit opt-out.
          # The persisted interactive trust state cannot be probed offline.
          if ((approve)) && [[ -n ${SSDEV_PROJECT_DIR-} && -f $SSDEV_PROJECT_DIR/.pi/APPEND_SYSTEM.md ]]; then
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
