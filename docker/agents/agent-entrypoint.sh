#!/usr/bin/env bash
set -euo pipefail

agent=${SSDEV_AGENT_NAME:-}
if [[ -z $agent && $# -gt 0 ]]; then
  case $(basename -- "$1") in
    pi|copilot|opencode) agent=$(basename -- "$1") ;;
  esac
fi
if [[ -z $agent ]]; then
  if [[ $# -eq 0 ]]; then
    printf 'ssdev: missing agent command\n' >&2
    exit 1
  fi
  exec -- "$@"
fi
if [[ $# -eq 0 ]]; then
  printf 'ssdev: missing command for %s\n' "$agent" >&2
  exit 1
fi
case $agent in
  pi|copilot|opencode) ;;
  *)
    printf 'ssdev: unsupported agent name: %s\n' "$agent" >&2
    exit 1
    ;;
esac

# Install static instructions into the fresh copy made by #215.
prepare_context() {
  local agent=$1 mode=$2 native_dir=$3
  local context_file native_file context_temp
  context_file=/opt/ssdev/agent-instructions/$agent/$mode.md
  case $agent in
    pi) native_file=$native_dir/AGENTS.md ;;
    copilot) native_file=$native_dir/copilot-instructions.md ;;
    opencode) native_file=$native_dir/AGENTS.md ;;
  esac
  if [[ ! -d $native_dir || -L $native_dir ]]; then
    printf 'ssdev: native instruction directory is not a real directory: %s\n' "$native_dir" >&2
    return 1
  fi
  if [[ ! -f $context_file || -L $context_file || ! -r $context_file ]]; then
    printf 'ssdev: cannot read %s %s instructions: %s\n' "$agent" "$mode" "$context_file" >&2
    return 1
  fi
  if [[ -L $native_file ]]; then
    printf 'ssdev: refusing to write through symlink: %s\n' "$native_file" >&2
    return 1
  fi
  if [[ -e $native_file && ! -f $native_file ]]; then
    printf 'ssdev: native instruction path is not a regular file: %s\n' "$native_file" >&2
    return 1
  fi
  if [[ -e $native_file && ! -r $native_file ]]; then
    printf 'ssdev: cannot read native instructions: %s\n' "$native_file" >&2
    return 1
  fi
  context_temp=$(mktemp "$native_dir/.ssdev-context.XXXXXX")
  cat -- "$context_file" > "$context_temp"
  if [[ -e $native_file ]]; then
    printf '\n\n' >> "$context_temp"
    cat -- "$native_file" >> "$context_temp"
  fi
  mv -fT -- "$context_temp" "$native_file"
}

source_dir=${SSDEV_USER_CONFIG_DIR:-/opt/ssdev/user-config}
mode=${SSDEV_MODE:-}
home_fallback=0
empty_source=
trap 'if [[ -n $empty_source ]]; then rm -rf -- "$empty_source"; fi' EXIT

staging_state=$(node -e '
  const fs = require("fs");
  try {
    fs.lstatSync(process.argv[1]);
    process.stdout.write("present");
  } catch (error) {
    if (error.code === "ENOENT") process.stdout.write("missing");
    else {
      process.stderr.write(`ssdev: cannot access ${process.argv[1]}: ${error.code || error.message}\n`);
      process.exit(1);
    }
  }
' "$source_dir") || exit 1
if [[ $staging_state == present && ( ! -d $source_dir || -L $source_dir ) ]]; then
  printf 'ssdev: user configuration staging path is not a real directory: %s\n' "$source_dir" >&2
  exit 1
fi
if [[ $staging_state == missing && $mode != project && $mode != module ]]; then
  exec -- "$@"
fi

if [[ $staging_state == present || $mode == project || $mode == module ]]; then
  home=${HOME:-}
  if [[ -z $home || $home != /* || ! -d $home || ! -w $home ]]; then
    if [[ $(id -u) -eq 1000 && -d /home/agent && -w /home/agent ]]; then
      home=/home/agent
    else
      home=/tmp
    fi
    home_fallback=1
  fi
  if [[ ! -d $home || ! -w $home ]]; then
    printf 'ssdev: no writable home directory for %s\n' "$agent" >&2
    exit 1
  fi
  if [[ $staging_state == missing ]]; then
    empty_source=$(mktemp -d)
    source_dir=$empty_source
  fi
  native_dir=$(node -e '
    try {
      const { copyUserConfig } = require("/usr/local/bin/ssdev-agent-config-copy.js");
      process.stdout.write(copyUserConfig(process.argv[1], process.argv[2], process.argv[3]));
    } catch (error) {
      process.stderr.write(`ssdev: ${error.message}\n`);
      process.exit(1);
    }
  ' "$agent" "$source_dir" "$home") || exit 1
  if [[ -n $empty_source ]]; then
    rm -rf -- "$empty_source"
    empty_source=
  fi
  if [[ $mode == project || $mode == module ]]; then
    (
      set -e
      context_temp=
      trap 'if [[ -n $context_temp ]]; then rm -f -- "$context_temp"; fi' EXIT
      trap 'printf "ssdev: could not prepare native instructions\n" >&2' ERR
      prepare_context "$agent" "$mode" "$native_dir"
    )
  fi
fi

if [[ $home_fallback == 1 ]]; then
  export HOME="$home"
fi

exec -- "$@"
