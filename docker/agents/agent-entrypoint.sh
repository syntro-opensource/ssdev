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

# Args: home; returns 0 for an absolute path without dot-dot or symlink components.
assert_safe_home() {
  local home=$1 current= part home_root
  local -a parts
  if ! home_root=$(realpath -s -- "$home"); then
    printf 'ssdev: cannot inspect HOME: %s\n' "$home" >&2
    return 1
  fi
  if [[ $home_root == / ]]; then
    printf 'ssdev: refusing to use filesystem root as HOME\n' >&2
    return 1
  fi
  IFS='/' read -r -a parts <<< "${home#/}"
  for part in "${parts[@]}"; do
    case $part in
      ''|.) continue ;;
      ..)
        printf 'ssdev: refusing dot-dot HOME component: %s\n' "$home" >&2
        return 1
        ;;
    esac
    current=$current/$part
    if [[ -L $current ]]; then
      printf 'ssdev: refusing symlinked HOME component: %s\n' "$current" >&2
      return 1
    fi
  done
}

context_personal_offset() {
  # Args: native file; generated heading; current and legacy end markers.
  # Prints the byte offset where the personal suffix starts.
  node -e '
    const fs = require("fs");
    const [file, heading, ...markers] = process.argv.slice(1);
    const data = fs.readFileSync(file);
    const start = Buffer.from(`${heading}\n`);
    if (!data.subarray(0, start.length).equals(start)) process.exit(1);
    let best;
    for (const marker of markers) {
      const markerBytes = Buffer.from(marker);
      let markerAt = data.indexOf(markerBytes, start.length - 1);
      while (markerAt >= 0) {
        if (data[markerAt + markerBytes.length] === 10) {
          const afterMarker = markerAt + markerBytes.length + 1;
          let personalAt;
          if (afterMarker === data.length) {
            personalAt = data.length;
          } else if (data.subarray(afterMarker, afterMarker + 2).equals(Buffer.from("\n\n"))) {
            personalAt = afterMarker + 2;
          } else {
            markerAt = data.indexOf(markerBytes, markerAt + 1);
            continue;
          }
          if (!best || markerAt < best.markerAt) best = { markerAt, personalAt };
          break;
        }
        markerAt = data.indexOf(markerBytes, markerAt + 1);
      }
    }
    if (!best) process.exit(1);
    process.stdout.write(String(best.personalAt));
  ' "$1" "$2" "$3" "$4"
}

# Install one mode's static instructions without following native symlinks.
prepare_context() {
  local agent=$1 mode=$2 home=$3
  local context_file other_context_file native_dir native_file relative current part
  local context_size other_size other_prefix_size skip_personal protected protected_root
  local other_mode previous_mode personal_offset native_size
  local -a parts
  context_file=/opt/ssdev/agent-instructions/$agent/$mode.md
  if [[ $mode == project ]]; then
    other_mode=module
    other_context_file=/opt/ssdev/agent-instructions/$agent/module.md
  else
    other_mode=project
    other_context_file=/opt/ssdev/agent-instructions/$agent/project.md
  fi
  # Normalize only this local view; the executed command keeps its original HOME.
  home=$(realpath -s -- "$home")
  if [[ ! -f $context_file || -L $context_file || ! -r $context_file ]]; then
    printf 'ssdev: cannot read %s %s instructions: %s\n' "$agent" "$mode" "$context_file" >&2
    return 1
  fi
  if ! command -v cmp >/dev/null 2>&1; then
    printf 'ssdev: cannot prepare instructions without cmp\n' >&2
    return 1
  fi
  case $agent in
    pi)
      native_dir=$home/.pi/agent
      native_file=$native_dir/AGENTS.md
      ;;
    copilot)
      native_dir=$home/.copilot
      native_file=$native_dir/copilot-instructions.md
      ;;
    opencode)
      native_dir=$home/.config/opencode
      native_file=$native_dir/AGENTS.md
      ;;
  esac

  # Existing paths are optional write-safety boundaries, not prerequisites.
  for protected in "${PWD:-}" "${SSDEV_PROJECT_DIR:-}" "${SSDEV_APP_DIR:-}" \
    "${SSDEV_VENDOR_DIR:-}" "${SSDEV_BIN_DIR:-}" "$source_dir"; do
    [[ -n $protected && $protected == /* && -d $protected ]] || continue
    if ! protected_root=$(CDPATH= cd -P -- "$protected" && pwd); then
      printf 'ssdev: cannot inspect protected path: %s\n' "$protected" >&2
      return 1
    fi
    if [[ $protected_root == / || $native_dir == "$protected_root" \
      || $native_dir == "$protected_root"/* || $protected_root == "$native_dir" \
      || $protected_root == "$native_dir"/* ]]; then
      printf 'ssdev: refusing to write instructions inside or above %s\n' "$protected_root" >&2
      return 1
    fi
  done

  # Reuse #215's fail-closed mount inspection before creating anything.
  if ! node -e '
    try {
      const { assertNoPersistentMounts } = require("/usr/local/bin/ssdev-agent-config-copy.js");
      assertNoPersistentMounts(process.argv[1]);
    } catch (error) {
      process.stderr.write(`ssdev: ${error.message}\n`);
      process.exit(1);
    }
  ' "$native_file"; then
    return 1
  fi

  relative=${native_dir#"$home"/}
  if [[ $relative == "$native_dir" || -z $relative ]]; then
    printf 'ssdev: native instruction directory is outside HOME: %s\n' "$native_dir" >&2
    return 1
  fi
  current=$home
  IFS='/' read -r -a parts <<< "$relative"
  for part in "${parts[@]}"; do
    current=$current/$part
    if [[ -L $current ]]; then
      printf 'ssdev: refusing to write through symlink: %s\n' "$current" >&2
      return 1
    fi
    if [[ -e $current && ! -d $current ]]; then
      printf 'ssdev: native instruction path is not a directory: %s\n' "$current" >&2
      return 1
    fi
    if [[ ! -d $current ]] && ! mkdir -- "$current"; then
      printf 'ssdev: could not create native instruction directory: %s\n' "$current" >&2
      return 1
    fi
  done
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
    skip_personal=0
    # Recognize either mode's previous output in fresh and existing copies.
    if cmp -s -- "$context_file" "$native_file"; then
      return 0
    fi
    printf '\n\n' >> "$context_temp"
    context_size=$(wc -c < "$context_file")
    if cmp -s -n "$((context_size + 2))" <(cat -- "$context_file"; printf '\n\n') -- "$native_file"; then
      return 0
    fi
    if [[ -f $other_context_file && ! -L $other_context_file && -r $other_context_file ]]; then
      if cmp -s -- "$other_context_file" "$native_file"; then
        cat -- "$context_file" > "$context_temp"
        skip_personal=1
      else
        other_size=$(wc -c < "$other_context_file")
        other_prefix_size=$((other_size + 2))
        if cmp -s -n "$other_prefix_size" <(cat -- "$other_context_file"; printf '\n\n') -- "$native_file"; then
          tail -c "+$((other_prefix_size + 1))" -- "$native_file" >> "$context_temp"
          skip_personal=1
        fi
      fi
    fi
    if [[ $skip_personal == 0 ]]; then
      # Pre-marker images end the generated block with this trust sentence.
      for previous_mode in "$mode" "$other_mode"; do
        if personal_offset=$(context_personal_offset "$native_file" "# ssdev $previous_mode environment" \
          '<!-- ssdev:generated-context-end -->' "no guarantee is made about the model's actual input or behaviour."); then
          native_size=$(wc -c < "$native_file")
          if [[ $personal_offset == "$native_size" ]]; then
            cat -- "$context_file" > "$context_temp"
          else
            tail -c "+$((personal_offset + 1))" -- "$native_file" >> "$context_temp"
          fi
          skip_personal=1
          break
        fi
      done
    fi
    if [[ $skip_personal == 0 ]]; then
      cat -- "$native_file" >> "$context_temp"
    fi
  fi
  mv -fT -- "$context_temp" "$native_file"
}

source_dir=${SSDEV_USER_CONFIG_DIR:-/opt/ssdev/user-config}
mode=${SSDEV_MODE:-}
home_fallback=0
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
  if ! assert_safe_home "$home"; then
    exit 1
  fi

  if [[ $staging_state == present ]]; then
    node /usr/local/bin/ssdev-agent-config-copy.js "$agent" "$source_dir" "$home" || exit 1
  fi
  if [[ $mode == project || $mode == module ]]; then
    (
      set -e
      context_temp=
      trap 'if [[ -n $context_temp ]]; then rm -f -- "$context_temp"; fi' EXIT
      trap 'printf "ssdev: could not prepare native instructions\n" >&2' ERR
      prepare_context "$agent" "$mode" "$home"
    )
  fi
fi

if [[ $home_fallback == 1 ]]; then
  export HOME="$home"
fi

exec -- "$@"
