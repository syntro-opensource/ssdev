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

source_dir=${SSDEV_USER_CONFIG_DIR:-/opt/ssdev/user-config}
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
if [[ $staging_state == present ]]; then
  if [[ ! -d $source_dir || -L $source_dir ]]; then
    printf 'ssdev: user configuration staging path is not a real directory: %s\n' "$source_dir" >&2
    exit 1
  fi

  home=${HOME:-}
  if [[ -z $home || $home != /* || ! -d $home || ! -w $home ]]; then
    if [[ $(id -u) -eq 1000 && -d /home/agent && -w /home/agent ]]; then
      home=/home/agent
    else
      home=/tmp
    fi
  fi
  if [[ ! -d $home || ! -w $home ]]; then
    printf 'ssdev: no writable home directory for %s\n' "$agent" >&2
    exit 1
  fi
  export HOME=$home

  node /usr/local/bin/ssdev-agent-config-copy.js "$agent" "$source_dir" "$home"
fi

# #214 context preparation belongs here, after optional configuration copying.
exec -- "$@"
