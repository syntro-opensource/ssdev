#!/usr/bin/env bash

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) || {
  printf 'ssdev: could not determine the proxy directory\n' >&2
  exit 1
}

validate_mode() {
  case ${SSDEV_MODE-} in
    project|module) ;;
    *)
      printf "ssdev: SSDEV_MODE must be either 'project' or 'module' in an ssdev agent container\n" >&2
      exit 1
      ;;
  esac
}

application_directory() {
  validate_mode
  if [[ -z ${SSDEV_APP_DIR-} ]]; then
    printf 'ssdev: SSDEV_APP_DIR is not set; cannot determine the application directory\n' >&2
    exit 1
  fi
  if [[ ! -e $SSDEV_APP_DIR ]]; then
    printf 'ssdev: SSDEV_APP_DIR does not name an accessible directory: %s\n' "$SSDEV_APP_DIR" >&2
    exit 1
  fi
  if [[ ! -d $SSDEV_APP_DIR ]]; then
    printf 'ssdev: SSDEV_APP_DIR does not name a directory: %s\n' "$SSDEV_APP_DIR" >&2
    exit 1
  fi
  if ! CDPATH= cd -P -- "$SSDEV_APP_DIR" 2>/dev/null; then
    printf 'ssdev: SSDEV_APP_DIR does not name an accessible directory: %s\n' "$SSDEV_APP_DIR" >&2
    exit 1
  fi
  export PWD
}

execute() {
  local command_name=$1
  shift
  if [[ $# -eq 0 ]]; then
    printf "ssdev: missing command; use 'ssdev %s -- <command>'\n" "$command_name" >&2
    exit 1
  fi
  if [[ $1 == host ]]; then
    if [[ ${2-} != -- ]]; then
      printf "ssdev: expected '--' immediately after the host alias; use 'ssdev %s host -- <command>'\n" "$command_name" >&2
      exit 1
    fi
    shift
  elif [[ $1 != -- ]]; then
    printf "ssdev: the service '%s' is not available inside an ssdev agent container; use 'ssdev %s -- <command>' for local execution\n" "$1" "$command_name" >&2
    exit 1
  fi
  shift
  if [[ $# -eq 0 ]]; then
    printf "ssdev: missing command; use 'ssdev %s -- <command>'\n" "$command_name" >&2
    exit 1
  fi
  application_directory
  exec -- "$@"
}

update_module_deps() {
  if [[ $# -gt 0 ]]; then
    printf 'ssdev: update-module-deps does not accept arguments\n' >&2
    exit 1
  fi
  validate_mode
  if [[ $SSDEV_MODE != module ]]; then
    printf 'ssdev: update-module-deps is only available in module mode; project mode has no module dependencies to update\n' >&2
    exit 1
  fi
  if [[ ${SSDEV_MODULE_MODE-} != 1 ]]; then
    printf 'ssdev: update-module-deps requires SSDEV_MODULE_MODE=1 in a module-mode agent container\n' >&2
    exit 1
  fi
  if [[ ! -f $script_dir/ssdev-update-module-deps ]]; then
    printf 'ssdev: update-module-deps updater is not available\n' >&2
    exit 1
  fi
  exec -- "$script_dir/ssdev-update-module-deps"
}

exec_node() {
  exec -- node "$script_dir/ssdev.js" "$@"
}

if [[ $# -eq 0 ]]; then
  exec_node
fi

command=$1
case $command in
  run|exec)
    command_name=$command
    shift
    execute "$command_name" "$@"
    ;;
  update-module-deps)
    shift
    update_module_deps "$@"
    ;;
  *)
    exec_node "$@"
    ;;
esac
