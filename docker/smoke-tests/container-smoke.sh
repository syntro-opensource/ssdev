#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
if [ "$#" -gt 0 ]; then shift; fi
platforms="${SSDEV_SMOKE_PLATFORMS:-linux/amd64}"
IFS=',' read -r -a platform_list <<< "$platforms"
script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
tmp_dir=$(mktemp -d)
container_name=

cleanup() {
  if [ -n "$container_name" ]; then
    docker rm -f "$container_name" >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

fail() {
  printf 'container smoke test: %s\n' "$*" >&2
  exit 1
}

pull_enabled=false
if [ "${SSDEV_SMOKE_PULL:-0}" = 1 ]; then
  pull_enabled=true
fi

run_container() {
  if [ "$pull_enabled" = true ]; then
    docker run "$@"
  else
    docker run --pull=never "$@"
  fi
}

pull_image() {
  if [ "$pull_enabled" = true ]; then
    docker pull --platform "$1" "$2" >/dev/null
  fi
}

run_php_metadata() {
  local platform=$1 image=$2 output=$3
  run_container --rm --platform "$platform" --entrypoint php "$image" -r '
    $extensions = get_loaded_extensions();
    sort($extensions);
    echo json_encode([
      "version" => PHP_VERSION,
      "binary" => PHP_BINARY,
      "iniPath" => PHP_CONFIG_FILE_PATH,
      "iniScanDir" => PHP_CONFIG_FILE_SCAN_DIR,
      "extensions" => $extensions,
      "timezone" => ini_get("date.timezone"),
      "memoryLimit" => ini_get("memory_limit"),
      "errorLog" => ini_get("error_log"),
      "opcache" => ini_get("opcache.enable"),
    ], JSON_UNESCAPED_SLASHES);
  ' > "$output"
}

check_php_version() {
  local metadata=$1 expected=$2
  local version
  version=$(jq -r '.version' "$metadata")
  case "$version" in
    "$expected".*) ;;
    *) fail "expected PHP $expected, received $version" ;;
  esac
}

check_alignment() {
  local platform=$1 expected=$2 host=$3
  shift 3
  local platform_id=${platform//\//-}
  local host_metadata="$tmp_dir/host-$platform_id.json"
  run_php_metadata "$platform" "$host" "$host_metadata"
  check_php_version "$host_metadata" "$expected"
  local image metadata
  for image in "$@"; do
    metadata="$tmp_dir/$(printf '%s' "$image" | tr '/:@' '___')-$platform_id.json"
    run_php_metadata "$platform" "$image" "$metadata"
    check_php_version "$metadata" "$expected"
    if ! diff -u "$host_metadata" "$metadata"; then
      fail "PHP runtime, extensions, or configuration differ between $host and $image"
    fi
  done
}

check_composer() {
  local platform=$1 image=$2
  run_container --rm --platform "$platform" --entrypoint composer "$image" --version >/dev/null
}

check_host_apache() {
  local platform=$1 image=$2
  run_container --rm --platform "$platform" --entrypoint apache2ctl "$image" -t >/dev/null
  run_container --rm --platform "$platform" --entrypoint sh "$image" -c \
    'test "$DOCUMENT_ROOT" = /var/www/html && test "$APACHE_SERVER_NAME" = localhost'
  container_name="ssdev-smoke-host-$$-${platform//\//-}"
  if ! run_container -d --name "$container_name" --platform "$platform" "$image" >/dev/null; then
    fail "could not start the default Apache command for $image"
  fi
  local smoke_file="ssdev-smoke-$$-${platform//\//-}.php"
  docker exec "$container_name" sh -c \
    'printf "%s\n" "<?php echo \"ssdev-ok\"; ?>" > "/var/www/html/$1"' sh "$smoke_file"
  local attempt response
  for attempt in {1..30}; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$container_name")" != true ]; then
      docker logs "$container_name" >&2 || true
      fail "Apache exited during startup"
    fi
    if response=$(docker exec "$container_name" curl -fsS "http://127.0.0.1/$smoke_file" 2>/dev/null) \
      && [ "$response" = ssdev-ok ]; then
      docker stop -t 10 "$container_name" >/dev/null
      docker rm "$container_name" >/dev/null
      container_name=
      return
    fi
    sleep 1
  done
  docker logs "$container_name" >&2 || true
  fail "Apache did not serve the smoke-test PHP response"
}

check_host() {
  local image=$1 expected=$2 platform
  for platform in "${platform_list[@]}"; do
    local platform_id=${platform//\//-}
    local metadata="$tmp_dir/host-only-$platform_id.json"
    pull_image "$platform" "$image"
    run_container --rm --platform "$platform" --entrypoint sh "$image" -c \
      'test "$(id -u)" = 33 && test "$(id -un)" = www-data && test "$HOME" = /var/www'
    run_php_metadata "$platform" "$image" "$metadata"
    check_php_version "$metadata" "$expected"
    local extension
    for extension in bcmath mysqli pdo pdo_mysql intl ldap gd soap tidy xsl zip exif gmp mbstring opcache; do
      if ! jq -e --arg extension "$extension" '
        .extensions | map(ascii_downcase | gsub("^zend "; "")) | index($extension) != null
      ' "$metadata" >/dev/null; then
        fail "required PHP extension $extension is missing"
      fi
    done
    jq -e '.timezone == "Europe/Zurich" and .memoryLimit == "512M" and .errorLog == "/dev/stderr"' \
      "$metadata" >/dev/null || fail 'inherited PHP configuration is missing'
    check_composer "$platform" "$image"
    check_host_apache "$platform" "$image"
  done
}

check_tool_discovery() {
  local platform=$1 image=$2
  run_container --rm --user 0:0 --platform "$platform" --entrypoint sh "$image" -c '
    set -eu
    test "$PWD" = /workspace
    rm -rf /var/www/html/vendor/bin /workspace/module/vendor/bin
    test ! -e /var/www/html/vendor/bin
    if command -v ssdev-application-tool >/dev/null 2>&1; then
      echo "unexpected preinstalled discovery tool" >&2
      exit 1
    fi
    composer_path=$(command -v composer)
    command -v node >/dev/null
    command -v npm >/dev/null
    mkdir -p /var/www/html/vendor/bin /workspace/module/vendor/bin
    printf "#!/bin/sh\n" > /var/www/html/vendor/bin/ssdev-application-tool
    echo "echo application" >> /var/www/html/vendor/bin/ssdev-application-tool
    printf "#!/bin/sh\n" > /workspace/module/vendor/bin/ssdev-application-tool
    echo "echo module" >> /workspace/module/vendor/bin/ssdev-application-tool
    printf "#!/bin/sh\n" > /var/www/html/vendor/bin/composer
    echo "echo application-composer" >> /var/www/html/vendor/bin/composer
    printf "#!/bin/sh\n" > /workspace/module/vendor/bin/composer
    echo "echo module-composer" >> /workspace/module/vendor/bin/composer
    chmod +x /var/www/html/vendor/bin/ssdev-application-tool /workspace/module/vendor/bin/ssdev-application-tool /var/www/html/vendor/bin/composer /workspace/module/vendor/bin/composer
    test "$(command -v ssdev-application-tool)" = /var/www/html/vendor/bin/ssdev-application-tool
    test "$(ssdev-application-tool)" = application
    test "$(/workspace/module/vendor/bin/ssdev-application-tool)" = module
    test "$(sh -c "command -v composer")" = "$composer_path"
    case "$PATH" in
      *"/workspace/module/vendor/bin"*) echo "module Composer binaries must not be added globally" >&2; exit 1 ;;
      *node_modules/.bin*) echo "project Node binaries must not be added globally" >&2; exit 1 ;;
    esac
  '
}

check_tools() {
  local platform=$1 image=$2
  run_container --rm -i --platform "$platform" --entrypoint bash "$image" -s <<'EOF'
set -eu
test "$(id -u)" = 1000
test "$(id -g)" = 1000
test "$HOME" = /home/agent
test "$PWD" = /workspace
node -e 'if (!process.versions.node.startsWith("24.")) process.exit(1)'
npm --version >/dev/null
git --version >/dev/null
gh --version >/dev/null
python3 --version >/dev/null
python3 -m pip --version >/dev/null
venv_dir=$(mktemp -d)
python3 -m venv "$venv_dir/venv"
"$venv_dir/venv/bin/python" --version >/dev/null
rm -rf "$venv_dir"
uv --version >/dev/null
uvx --version >/dev/null
playwright --version >/dev/null
test -n "${PLAYWRIGHT_BROWSERS_PATH:-}"
test -d "$PLAYWRIGHT_BROWSERS_PATH"
test -n "$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f \( -name chrome -o -name headless_shell \) -print -quit)"
command -v xvfb-run >/dev/null
rg --version >/dev/null
jq --version >/dev/null
make --version >/dev/null
curl --version >/dev/null
wget --version >/dev/null
ssh -V >/dev/null 2>&1
zip -v >/dev/null
unzip -v >/dev/null
test -x /usr/local/bin/ssdev
bash -n /usr/local/bin/ssdev
test -x /usr/local/bin/ssdev-agent-entrypoint
bash -n /usr/local/bin/ssdev-agent-entrypoint
node --check /usr/local/bin/ssdev-agent-config-copy.js
test -f /usr/local/bin/ssdev.js
node --check /usr/local/bin/ssdev.js
SSDEV_MODE=project ssdev --help | grep -F 'current agent container' >/dev/null
test -x /usr/local/bin/ssdev-update-module-deps
node --check /usr/local/bin/ssdev-update-module-deps
test -f /opt/ssdev/moduleProvisioning.php
test -f /opt/ssdev/moduleConfig.js
test ! -S /var/run/docker.sock
composer --version >/dev/null
EOF
  check_tool_discovery "$platform" "$image"
  check_proxy "$platform" "$image"
  check_proxy_tty "$platform" "$image"
  check_proxy_interactive_bash "$platform" "$image"
  check_proxy_ctrl_c "$platform" "$image"
  run_container --rm --platform "$platform" \
    -v "$script_dir/browser-smoke.js:/tmp/ssdev-browser-smoke.js:ro" \
    --entrypoint bash "$image" -c \
    'NODE_PATH="$(npm root -g)" node /tmp/ssdev-browser-smoke.js'
}

check_proxy() {
  local platform=$1 image=$2
  run_container --rm -i --platform "$platform" --entrypoint bash "$image" -s <<'EOF'
set -eu
test "$(id -u)" = 1000
export SSDEV_MODE=project
export SSDEV_PROJECT_DIR=/tmp/ssdev-proxy-app
export SSDEV_APP_DIR=/tmp/ssdev-proxy-app
export SSDEV_APP_URL=http://host
export SSDEV_MODULE_MODE=0
export SSDEV_TEST_VALUE='value with spaces'
mkdir -p "$SSDEV_APP_DIR" /workspace/module
cd /workspace
before=$PWD
output=$(printf 'proxy input' | ssdev exec -- sh -c \
  'test "$PWD" = "$SSDEV_APP_DIR" && test "$1" = "argument with spaces" && test "$SSDEV_TEST_VALUE" = "value with spaces" && cat' \
  sh 'argument with spaces')
test "$output" = 'proxy input'
test "$PWD" = "$before"
ssdev run host -- true
test "$PWD" = "$before"
test "$(ssdev url)" = http://host
if ssdev exec -- sh -c 'exit 23'; then
  echo 'proxy did not propagate the child exit status' >&2
  exit 1
else
  test "$?" -eq 23
fi
if ssdev down >/tmp/ssdev-proxy-error 2>&1; then
  echo 'unsupported lifecycle command unexpectedly succeeded' >&2
  exit 1
fi
grep -F 'host machine' /tmp/ssdev-proxy-error >/dev/null
if ssdev exec database -- mysql >/tmp/ssdev-proxy-error 2>&1; then
  echo 'unsupported service unexpectedly succeeded' >&2
  exit 1
fi
grep -F "service 'database'" /tmp/ssdev-proxy-error >/dev/null
if ssdev update-module-deps >/tmp/ssdev-proxy-error 2>&1; then
  echo 'project-mode dependency update unexpectedly succeeded' >&2
  exit 1
fi
export SSDEV_MODE=module
export SSDEV_PROJECT_DIR=/workspace/module
export SSDEV_MODULE_MODE=1
cd /workspace/module
before=$PWD
ssdev exec -- sh -c 'test "$PWD" = "$SSDEV_APP_DIR"'
test "$PWD" = "$before"
test ! -S /var/run/docker.sock
EOF
}

check_proxy_tty() {
  local platform=$1 image=$2
  run_container --rm -t --platform "$platform" --entrypoint bash "$image" -c \
    "set -eu
     test -t 0
     test -t 1
     export SSDEV_MODE=project SSDEV_APP_DIR=/tmp
     ssdev exec -- sh -c 'test -t 0 && test -t 1 && (exec 9<>/dev/tty) && test \"\$PWD\" = \"\$SSDEV_APP_DIR\"'"
}

check_proxy_interactive_bash() {
  local platform=$1 image=$2
  run_container --rm -i --platform "$platform" --entrypoint bash "$image" -s <<'SMOKE'
set -eu
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export SSDEV_MODE=project SSDEV_APP_DIR=/tmp
set +e
{
  printf 'set -o | grep "^monitor"\n'
  printf 'sleep 0.2 &\n'
  printf 'jobs\n'
  printf 'exit\n'
} | timeout --kill-after=1 10 script -q -e -c "exec ssdev exec -- bash --noprofile --norc -i" /dev/null >"$work/output" 2>&1
status=$?
set -e
if [ "$status" -ne 0 ]; then
  cat "$work/output" >&2
  echo "interactive Bash status was $status" >&2
  exit 1
fi
grep -E 'monitor[[:space:]]+on' "$work/output" >/dev/null
grep -E 'sleep 0.2' "$work/output" >/dev/null
SMOKE
}

check_proxy_ctrl_c() {
  local platform=$1 image=$2
  run_container --rm -i --platform "$platform" --entrypoint bash "$image" -s <<'SMOKE'
set -eu
work=$(mktemp -d)
cleanup() {
  jobs -pr | while read -r pid; do kill "$pid" 2>/dev/null || true; done
  rm -rf "$work"
}
trap cleanup EXIT
cat > "$work/child.js" <<'CHILD'
const fs = require('fs');
let count = 0;
let timer;
process.on('SIGINT', () => {
  count += 1;
  fs.writeFileSync(process.env.SSDEV_TEST_COUNT_FILE, String(count));
  clearTimeout(timer);
  timer = setTimeout(() => process.exit(42), 100);
});
fs.writeFileSync(process.env.SSDEV_TEST_READY_FILE, String(process.pid));
setInterval(() => {}, 1000);
CHILD
cat > "$work/run.sh" <<'RUN'
#!/usr/bin/env bash
set -u -o pipefail
cleanup() {
  jobs -pr | while read -r pid; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
printf -v pty_command 'exec ssdev exec -- node %q' "$SSDEV_TEST_CHILD_SCRIPT"
(
  attempts=0
  while [ ! -f "$SSDEV_TEST_READY_FILE" ]; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge "${SSDEV_TEST_READY_ATTEMPTS:-100}" ]; then
      echo 'child did not become ready' >&2
      exit 1
    fi
    sleep 0.05
  done
  printf '\003'
) | script -q -e -c "$pty_command" /dev/null
RUN
export SSDEV_MODE=project
export SSDEV_APP_DIR="$work"
export SSDEV_TEST_READY_FILE="$work/ready"
export SSDEV_TEST_COUNT_FILE="$work/count"
export SSDEV_TEST_CHILD_SCRIPT="$work/child.js"
set +e
timeout --kill-after=1 10 bash "$work/run.sh" >"$work/output" 2>&1
status=$?
set -e
if [ "$status" -ne 42 ] || [ ! -f "$SSDEV_TEST_COUNT_FILE" ]; then
  cat "$work/output" >&2
  echo "PTY proxy status was $status" >&2
  exit 1
fi
count=$(cat "$SSDEV_TEST_COUNT_FILE")
if [ "$count" != 1 ]; then
  echo "expected one SIGINT, received $count" >&2
  exit 1
fi
cat > "$work/failing.js" <<'CHILD'
process.exit(1);
CHILD
export SSDEV_TEST_CHILD_SCRIPT="$work/failing.js"
export SSDEV_TEST_READY_FILE="$work/never-ready"
export SSDEV_TEST_READY_ATTEMPTS=20
set +e
started=$SECONDS
timeout --kill-after=1 3 bash "$work/run.sh" >"$work/failure-output" 2>&1
failure_status=$?
set -e
elapsed=$((SECONDS - started))
if [ "$failure_status" -eq 0 ] || [ "$failure_status" -eq 124 ] || [ "$failure_status" -eq 137 ] || [ "$elapsed" -ge 3 ]; then
  cat "$work/failure-output" >&2
  echo "failed proxy startup took $elapsed seconds with status $failure_status" >&2
  exit 1
fi
if ! grep -q 'child did not become ready' "$work/failure-output"; then
  cat "$work/failure-output" >&2
  echo 'failed proxy startup did not produce a readiness diagnostic' >&2
  exit 1
fi
SMOKE
}

check_config() {
  local platform=$1 image=$2 expected_cmd=$3 expected_entrypoint=${4:-}
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    if [ "$pull_enabled" = false ]; then
      fail "image $image is not available locally; refusing to pull during smoke testing"
    fi
    pull_image "$platform" "$image"
  fi
  local config
  config=$(docker image inspect --format '{{json .Config}}' "$image")
  if [ -n "$expected_entrypoint" ]; then
    if ! jq -e --arg entrypoint "$expected_entrypoint" --argjson cmd "$expected_cmd" '
      .Entrypoint == [$entrypoint]
      and .Cmd == $cmd
      and (.Healthcheck == null or .Healthcheck.Test == ["NONE"])
      and .StopSignal == "SIGTERM"
    ' <<< "$config" >/dev/null; then
      fail "unexpected entrypoint, command, healthcheck, or stop signal for $image: $config"
    fi
  elif ! jq -e --argjson cmd "$expected_cmd" '
    (.Entrypoint == [] or .Entrypoint == null)
    and .Cmd == $cmd
    and (.Healthcheck == null or .Healthcheck.Test == ["NONE"])
    and .StopSignal == "SIGTERM"
  ' <<< "$config" >/dev/null; then
    fail "unexpected entrypoint, command, healthcheck, or stop signal for $image: $config"
  fi
}

check_user_override() {
  local platform=$1 image=$2
  run_container --rm --platform "$platform" --user 12345:12345 --group-add 33 \
    --entrypoint sh "$image" -c '
      set -eu
      test "$(id -u)" = 12345
      test "$(id -g)" = 12345
      groups=$(id -G)
      case " $groups " in *" 33 "*) ;; *) exit 1 ;; esac
      touch /tmp/ssdev-uid-gid-override
      proxy_uid=$(
        SSDEV_MODE=project SSDEV_PROJECT_DIR=/tmp SSDEV_APP_DIR=/tmp SSDEV_APP_URL=http://host \
          ssdev exec -- id -u
      )
      test "$proxy_uid" = 12345
    '
}

check_default_shell() {
  local platform=$1 image=$2 pid attempt
  run_container --rm --platform "$platform" "$image" </dev/null >/dev/null &
  pid=$!
  for attempt in {1..20}; do
    if ! kill -0 "$pid" 2>/dev/null; then
      if ! wait "$pid"; then
        fail "default command failed for $image"
      fi
      return
    fi
    sleep 1
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  fail "default command did not exit for $image"
}

check_stop() {
  local platform=$1 image=$2
  container_name="ssdev-smoke-stop-$$-${platform//\//-}"
  run_container -d --name "$container_name" --platform "$platform" --entrypoint bash "$image" -c \
    'trap "exit 0" TERM; while :; do sleep 1; done' >/dev/null
  sleep 1
  docker stop -t 5 "$container_name" >/dev/null
  local exit_code
  exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$container_name")
  docker rm "$container_name" >/dev/null
  container_name=
  [ "$exit_code" = 0 ] || fail "container did not stop cleanly"
}

check_no_apache() {
  local platform=$1 image=$2
  run_container --rm --platform "$platform" --entrypoint bash "$image" -c \
    '! pgrep -x apache2 >/dev/null'
}

check_base() {
  local host=$1 image=$2 expected=$3 platform
  for platform in "${platform_list[@]}"; do
    pull_image "$platform" "$host"
    pull_image "$platform" "$image"
    check_alignment "$platform" "$expected" "$host" "$image"
    check_composer "$platform" "$image"
    check_tools "$platform" "$image"
    check_config "$platform" "$image" '["bash"]'
    check_user_override "$platform" "$image"
    check_no_apache "$platform" "$image"
    check_default_shell "$platform" "$image"
    check_stop "$platform" "$image"
  done
}

check_user_config() {
  local platform=$1 image=$2 agent=$3
  local platform_id=${platform//\//-}
  local source="$tmp_dir/user-config-$agent-$platform_id"
  mkdir -p "$source/nested" "$source/empty" "$source/skills/review" "$source/agents" "$source/common"
  printf 'original\n' > "$source/nested/target.txt"
  printf 'dotfile\n' > "$source/.dotfile"
  printf 'spaces\n' > "$source/file with spaces"
  printf '# Skill\n' > "$source/skills/review/SKILL.md"
  printf '# Reviewer\n' > "$source/agents/reviewer.agent.md"
  printf 'instructions\n' > "$source/common/instructions.md"
  printf '#!/bin/sh\n' > "$source/script"
  chmod 0751 "$source/script"
  chmod -R a+rX "$source"
  ln -s nested/target.txt "$source/link"
  ln -s link "$source/chain"
  ln -s missing/../common/instructions.md "$source/missing-intermediate"
  ln -s ../outside "$source/external"
  ln -s /etc/passwd "$source/absolute"
  run_container --rm --platform "$platform" \
    -v "$source:/opt/ssdev/user-config:ro" \
    "$image" sh -c '
      set -eu
      case $SSDEV_AGENT_NAME in
        pi) destination=$HOME/.pi/agent ;;
        copilot) destination=$HOME/.copilot ;;
        opencode) destination=$HOME/.config/opencode ;;
      esac
      test -f "$destination/nested/target.txt"
      test -f "$destination/.dotfile"
      test -f "$destination/file with spaces"
      test -d "$destination/empty"
      test -f "$destination/skills/review/SKILL.md"
      if [ "$SSDEV_AGENT_NAME" = copilot ]; then
        test -f "$destination/agents/reviewer.agent.md"
      fi
      test -x "$destination/script"
      test "$(readlink "$destination/link")" = nested/target.txt
      test "$(readlink "$destination/chain")" = link
      test -f "$destination/common/instructions.md"
      test ! -L "$destination/missing-intermediate"
      test ! -L "$destination/external"
      test ! -L "$destination/absolute"
      printf "runtime\n" > "$destination/nested/target.txt"
      grep -qx original /opt/ssdev/user-config/nested/target.txt
    '
  run_container --rm --user 12345:12345 --platform "$platform" \
    -e SSDEV_MODE=project \
    -v "$source:/opt/ssdev/user-config:ro" \
    "$image" sh -c '
      set -eu
      case $SSDEV_AGENT_NAME in
        pi) destination=$HOME/.pi/agent; native_file=$destination/AGENTS.md ;;
        copilot) destination=$HOME/.copilot; native_file=$destination/copilot-instructions.md ;;
        opencode) destination=$HOME/.config/opencode; native_file=$destination/AGENTS.md ;;
      esac
      test "$HOME" = /tmp
      test -f "$destination/nested/target.txt"
      test -f "$native_file"
    '
  if run_container --rm --platform "$platform" "$image" sh -c 'exit 23'; then
    fail 'agent entrypoint did not propagate the command exit status'
  else
    [ "$?" -eq 23 ] || fail 'agent entrypoint changed the command exit status'
  fi
  run_container --rm --platform "$platform" --entrypoint bash "$image" -c '
    set -eu
    mkdir -p /tmp/ssdev-unreadable/parent
    chmod 000 /tmp/ssdev-unreadable/parent
    if SSDEV_AGENT_NAME="$1" SSDEV_USER_CONFIG_DIR=/tmp/ssdev-unreadable/parent/config \
      /usr/local/bin/ssdev-agent-entrypoint true; then
      echo "unreadable staging path was ignored for $1" >&2
      exit 1
    else
      test "$?" -ne 0
    fi
  ' bash "$agent"
  set +e
  local io_output io_status
  io_output=$(printf 'stdin payload\n' | run_container --rm -i --platform "$platform" \
    -v "$source:/opt/ssdev/user-config:ro" \
    "$image" sh -c 'cat; printf "argument:%s\n" "$1"; exit 23' sh 'argument with spaces')
  io_status=$?
  set -e
  [ "$io_status" -eq 23 ] || fail 'mounted-config entrypoint changed the exit status'
  [[ $io_output == *"stdin payload"* ]] || fail 'mounted-config entrypoint lost stdin'
  [[ $io_output == *"argument:argument with spaces"* ]] || fail 'mounted-config entrypoint changed arguments'
  container_name="ssdev-smoke-entrypoint-$$-${agent}-${platform_id}"
  run_container -d --name "$container_name" --platform "$platform" \
    -e SSDEV_MODE=project \
    -v "$source:/opt/ssdev/user-config:ro" \
    "$image" bash -c 'trap "exit 42" TERM; while :; do sleep 1; done' >/dev/null
  sleep 1
  docker stop -t 5 "$container_name" >/dev/null
  local signal_status
  signal_status=$(docker inspect -f '{{.State.ExitCode}}' "$container_name")
  docker rm "$container_name" >/dev/null
  container_name=
  [ "$signal_status" = 42 ] || fail 'mounted-config entrypoint did not preserve signal handling'
}

check_context() {
  local platform=$1 image=$2 agent=$3
  local platform_id=${platform//\//-}
  local source="$tmp_dir/context-$agent-$platform_id"
  local project="$tmp_dir/context-project-$agent-$platform_id"
  local personal_name expected_personal io_output io_status
  local persistent native_target persistent_name relative_native_dir output old_source upgrade_source
  mkdir -p "$source" "$project"
  case $agent in
    pi|opencode) personal_name=AGENTS.md ;;
    copilot) personal_name=copilot-instructions.md ;;
  esac
  expected_personal="$tmp_dir/context-personal-$agent-$platform_id"
  printf '## Personal\n\n- [x] keep **formatting**\n*no final newline*' > "$expected_personal"
  cp "$expected_personal" "$source/$personal_name"
  printf 'project sentinel\n' > "$project/sentinel"

  run_container --rm --platform "$platform" \
    -e SSDEV_MODE=project \
    -v "$source:/opt/ssdev/user-config:ro" \
    -v "$project:/var/www/html" \
    "$image" sh -c '
      set -eu
      case $SSDEV_AGENT_NAME in
        pi) destination=$HOME/.pi/agent/AGENTS.md ;;
        copilot) destination=$HOME/.copilot/copilot-instructions.md ;;
        opencode) destination=$HOME/.config/opencode/AGENTS.md ;;
      esac
      expected=$(mktemp)
      trap "rm -f \"$expected\"" EXIT
      cat "/opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/project.md" > "$expected"
      printf "\n\n" >> "$expected"
      cat "/opt/ssdev/user-config/$1" >> "$expected"
      cmp "$expected" "$destination"
      grep -F '"'"'SSDEV_PROJECT_DIR'"'"' "$destination" >/dev/null
      grep -F '"'"'playwright screenshot --browser chromium "$SSDEV_APP_URL" /tmp/application.png'"'"' "$destination" >/dev/null
      ! grep -F '"'"'ssdev update-module-deps'"'"' "$destination" >/dev/null
      test "$(cat /var/www/html/sentinel)" = "project sentinel"
    ' sh "$personal_name"
  cmp "$expected_personal" "$source/$personal_name"
  grep -qx 'project sentinel' "$project/sentinel"

  old_source="$tmp_dir/context-old-$agent-$platform_id"
  mkdir -p "$old_source"
  run_container --rm --platform "$platform" --entrypoint cat "$image" \
    "/opt/ssdev/agent-instructions/$agent/project.md" > "$old_source/$personal_name"
  printf '\n\n' >> "$old_source/$personal_name"
  printf '## Personal suffix\n\n- [x] keep this' > "$old_source/personal-suffix"
  cat "$old_source/personal-suffix" >> "$old_source/$personal_name"
  run_container --rm --platform "$platform" \
    -e SSDEV_MODE=module \
    -v "$old_source:/opt/ssdev/user-config:ro" \
    "$image" sh -c '
      set -eu
      case $SSDEV_AGENT_NAME in
        pi) destination=$HOME/.pi/agent/AGENTS.md ;;
        copilot) destination=$HOME/.copilot/copilot-instructions.md ;;
        opencode) destination=$HOME/.config/opencode/AGENTS.md ;;
      esac
      expected=$(mktemp)
      trap "rm -f \"$expected\"" EXIT
      cat "/opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/module.md" > "$expected"
      printf "\n\n" >> "$expected"
      cat /opt/ssdev/user-config/personal-suffix >> "$expected"
      cmp "$expected" "$destination"
    '

  upgrade_source="$tmp_dir/context-upgrade-$agent-$platform_id"
  mkdir -p "$upgrade_source"
  printf '## Personal suffix\n\nkeep upgrade bytes' > "$upgrade_source/personal-suffix"
  for upgrade_kind in legacy current duplicate; do
    run_container --rm --platform "$platform" --entrypoint cat "$image" \
      "/opt/ssdev/agent-instructions/$agent/module.md" > "$upgrade_source/$personal_name"
    if [[ $upgrade_kind == duplicate ]]; then
      printf '\n\n' >> "$upgrade_source/$personal_name"
      run_container --rm --platform "$platform" --entrypoint cat "$image" \
        "/opt/ssdev/agent-instructions/$agent/module.md" >> "$upgrade_source/$personal_name"
    elif [[ $upgrade_kind == legacy ]]; then
      sed -e '/^<!-- ssdev:generated-context-end /d' \
        -e 's/Composer does not install/OLD Composer does not install/' \
        "$upgrade_source/$personal_name" > "$upgrade_source/legacy"
      mv "$upgrade_source/legacy" "$upgrade_source/$personal_name"
    else
      sed -e '/^<!-- ssdev:generated-context-end /d' \
        "$upgrade_source/$personal_name" > "$upgrade_source/legacy"
      printf '<!-- ssdev:generated-context-end -->\n' >> "$upgrade_source/legacy"
      mv "$upgrade_source/legacy" "$upgrade_source/$personal_name"
    fi
    printf '\n\n' >> "$upgrade_source/$personal_name"
    cat "$upgrade_source/personal-suffix" >> "$upgrade_source/$personal_name"
    run_container --rm --platform "$platform" \
      -e SSDEV_MODE=module \
      -v "$upgrade_source:/opt/ssdev/user-config:ro" \
      "$image" sh -c '
        set -eu
        case $SSDEV_AGENT_NAME in
          pi) destination=$HOME/.pi/agent/AGENTS.md ;;
          copilot) destination=$HOME/.copilot/copilot-instructions.md ;;
          opencode) destination=$HOME/.config/opencode/AGENTS.md ;;
        esac
        expected=$(mktemp)
        trap "rm -f \"$expected\"" EXIT
        cat "/opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/module.md" > "$expected"
        printf "\n\n" >> "$expected"
        cat /opt/ssdev/user-config/personal-suffix >> "$expected"
        cmp "$expected" "$destination"
      '
  done

  run_container --rm --platform "$platform" --entrypoint bash "$image" -c '
    set -eu
    case $SSDEV_AGENT_NAME in
      pi) native_dir=$HOME/.pi/agent; native_file=$native_dir/AGENTS.md ;;
      copilot) native_dir=$HOME/.copilot; native_file=$native_dir/copilot-instructions.md ;;
      opencode) native_dir=$HOME/.config/opencode; native_file=$native_dir/AGENTS.md ;;
    esac
    rm -rf "$native_dir"
    SSDEV_MODE=unknown /usr/local/bin/ssdev-agent-entrypoint true
    test ! -e "$native_file"
    SSDEV_MODE=project /usr/local/bin/ssdev-agent-entrypoint true
    SSDEV_MODE=project /usr/local/bin/ssdev-agent-entrypoint true
    cmp /opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/project.md "$native_file"
    ! grep -F '"'"'ssdev update-module-deps'"'"' "$native_file" >/dev/null
    SSDEV_MODE=module /usr/local/bin/ssdev-agent-entrypoint true
    cmp /opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/module.md "$native_file"
    grep -F '"'"'ssdev update-module-deps'"'"' "$native_file" >/dev/null
    SSDEV_MODE= /usr/local/bin/ssdev-agent-entrypoint true
    cmp /opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/module.md "$native_file"
    env -u SSDEV_MODE /usr/local/bin/ssdev-agent-entrypoint true
    cmp /opt/ssdev/agent-instructions/$SSDEV_AGENT_NAME/module.md "$native_file"
  '

  run_container --rm --platform "$platform" --entrypoint bash "$image" -c '
    set -eu
    case $SSDEV_AGENT_NAME in
      pi) native_dir=$HOME/.pi/agent; native_file=$native_dir/AGENTS.md ;;
      copilot) native_dir=$HOME/.copilot; native_file=$native_dir/copilot-instructions.md ;;
      opencode) native_dir=$HOME/.config/opencode; native_file=$native_dir/AGENTS.md ;;
    esac
    rm -rf "$native_dir"
    mkdir -p "$native_dir"
    printf "do not change" > "$HOME/context-target"
    ln -s "$HOME/context-target" "$native_file"
    if SSDEV_MODE=project /usr/local/bin/ssdev-agent-entrypoint true 2>/tmp/context-error; then
      echo "symlinked native instructions were replaced" >&2
      exit 1
    fi
    test "$(cat "$HOME/context-target")" = "do not change"
    grep -F "symlink" /tmp/context-error >/dev/null
    rm -rf "$native_dir"
    mkdir -p "$HOME/context-target-dir"
    ln -s "$HOME/context-target-dir" "$native_dir"
    if SSDEV_MODE=project /usr/local/bin/ssdev-agent-entrypoint true 2>/tmp/context-error; then
      echo "symlinked native directory was followed" >&2
      exit 1
    fi
    test -z "$(find "$HOME/context-target-dir" -type f -print -quit)"
    grep -F "symlink" /tmp/context-error >/dev/null
  '

  run_container --rm --platform "$platform" --entrypoint bash "$image" -c '
    set -eu
    case $SSDEV_AGENT_NAME in
      pi) native_dir=$HOME/.pi/agent; native_file=$native_dir/AGENTS.md ;;
      copilot) native_dir=$HOME/.copilot; native_file=$native_dir/copilot-instructions.md ;;
      opencode) native_dir=$HOME/.config/opencode; native_file=$native_dir/AGENTS.md ;;
    esac
    native_name=${native_file##*/}
    native_dir=/workspace/${native_dir#"$HOME"/}
    native_file=$native_dir/$native_name
    rm -rf "$native_dir"
    mkdir -p "$native_dir"
    cd /tmp
    if HOME=/workspace SSDEV_PROJECT_DIR="$native_dir" SSDEV_MODE=project \
      /usr/local/bin/ssdev-agent-entrypoint true 2>/tmp/context-overlap-error; then
      echo "protected path was writable" >&2
      exit 1
    fi
    test ! -e "$native_file"
    grep -F "refusing to write" /tmp/context-overlap-error >/dev/null
    if HOME=/workspace/. SSDEV_PROJECT_DIR="$native_dir" SSDEV_MODE=project \
      /usr/local/bin/ssdev-agent-entrypoint true 2>/tmp/context-overlap-error; then
      echo "dotted HOME bypassed protected path checks" >&2
      exit 1
    fi
    test ! -e "$native_file"
    grep -F "refusing to write" /tmp/context-overlap-error >/dev/null
    output=$(HOME=/workspace/. SSDEV_MODE=project /usr/local/bin/ssdev-agent-entrypoint \
      sh -c "printf %s \"\$HOME\"")
    test "$output" = /workspace/.
    test -f "$native_file"
  ' || fail 'context overlap smoke failed'

  persistent="$tmp_dir/context-persistent-$agent-$platform_id"
  mkdir -p "$persistent"
  case $agent in
    pi)
      persistent_name=AGENTS.md
      native_target=/home/agent/.pi/agent
      ;;
    copilot)
      persistent_name=copilot-instructions.md
      native_target=/home/agent/.copilot
      ;;
    opencode)
      persistent_name=AGENTS.md
      native_target=/home/agent/.config/opencode
      ;;
  esac
  printf 'host sentinel' > "$persistent/$persistent_name"
  chmod 0777 "$persistent"
  chmod 0666 "$persistent/$persistent_name"
  if run_container --rm --platform "$platform" \
    -e SSDEV_MODE=project \
    -v "$persistent:$native_target" \
    "$image" true; then
    fail 'context replaced a bind-mounted native directory'
  fi
  grep -qx 'host sentinel' "$persistent/$persistent_name" \
    || fail 'context changed a bind-mounted host file'

  run_container --rm --platform "$platform" --entrypoint bash "$image" -c '
    set -eu
    case $SSDEV_AGENT_NAME in
      pi) native_dir=$HOME/.pi/agent; native_name=AGENTS.md ;;
      copilot) native_dir=$HOME/.copilot; native_name=copilot-instructions.md ;;
      opencode) native_dir=$HOME/.config/opencode; native_name=AGENTS.md ;;
    esac
    relative_native_dir=${native_dir#"$HOME"/}
    rm -rf "$HOME/context-home-target" "$HOME/context-home-link"
    mkdir -p "$HOME/context-home-target"
    ln -s "$HOME/context-home-target" "$HOME/context-home-link"
    if HOME="$HOME/context-home-link" SSDEV_MODE=project \
      /usr/local/bin/ssdev-agent-entrypoint true 2>/tmp/context-home-error; then
      echo "symlinked HOME was accepted" >&2
      exit 1
    fi
    test ! -e "$HOME/context-home-target/$relative_native_dir/$native_name"
    grep -F "symlinked HOME" /tmp/context-home-error >/dev/null
    newline=$(printf "\n_")
    newline=${newline%_}
    newline_home="$HOME/context-newline-"$newline
    rm -rf "$newline_home" "$HOME/context-newline-target"
    mkdir -p "$newline_home" "$HOME/context-newline-target"
    ln -s "$HOME/context-newline-target" "$newline_home/sub"
    if HOME="$newline_home/sub" SSDEV_MODE=project \
      /usr/local/bin/ssdev-agent-entrypoint true 2>/tmp/context-home-error; then
      echo "newline HOME bypassed symlink checks" >&2
      exit 1
    fi
    test -z "$(find "$HOME/context-newline-target" -type f -print -quit)"
    grep -F "newline" /tmp/context-home-error >/dev/null
  '

  run_container --rm --platform "$platform" \
    -v "$source:/opt/ssdev/user-config:ro" \
    --entrypoint bash "$image" -c '
    set -eu
    output=$(HOME="$HOME/" SSDEV_MODE=unknown /usr/local/bin/ssdev-agent-entrypoint \
      sh -c "echo \$HOME")
    test "$output" = "$HOME/"
  '

  set +e
  io_output=$(printf 'context stdin\n' | run_container --rm -i --platform "$platform" \
    -e SSDEV_MODE=project "$image" sh -c 'cat; printf "argument:%s\n" "$1"; exit 23' sh 'argument with spaces')
  io_status=$?
  set -e
  [ "$io_status" -eq 23 ] || fail 'context entrypoint changed the command exit status'
  [[ $io_output == *'context stdin'* && $io_output == *'argument:argument with spaces'* ]] \
    || fail 'context entrypoint changed streams or arguments'
  run_container --rm -t --platform "$platform" -e SSDEV_MODE=project \
    "$image" sh -c 'test -t 0 && test -t 1'
}

check_agent() {
  local host=$1 base=$2 image=$3 agent=$4 version=$5 expected=$6 platform
  for platform in "${platform_list[@]}"; do
    pull_image "$platform" "$host"
    pull_image "$platform" "$base"
    pull_image "$platform" "$image"
    check_alignment "$platform" "$expected" "$host" "$base" "$image"
    check_composer "$platform" "$image"
    check_tools "$platform" "$image"
    check_config "$platform" "$image" "[\"$agent\"]" /usr/local/bin/ssdev-agent-entrypoint
    check_user_config "$platform" "$image" "$agent"
    check_context "$platform" "$image" "$agent"
    check_user_override "$platform" "$image"
    check_no_apache "$platform" "$image"
    check_stop "$platform" "$image"
    local output
    if ! output=$(run_container --rm --platform "$platform" --entrypoint "$agent" "$image" --version 2>&1); then
      printf '%s\n' "$output" >&2
      fail "$agent --version failed"
    fi
    if ! printf '%s\n' "$output" | grep -F "$version" >/dev/null; then
      fail "$agent version does not contain $version: $output"
    fi
  done
}

case "$mode" in
  host)
    [ "$#" -eq 2 ] || fail 'usage: container-smoke.sh host IMAGE PHP_VERSION'
    check_host "$1" "$2"
    ;;
  base)
    [ "$#" -eq 3 ] || fail 'usage: container-smoke.sh base HOST_IMAGE BASE_IMAGE PHP_VERSION'
    check_base "$1" "$2" "$3"
    ;;
  agent)
    [ "$#" -eq 6 ] || fail 'usage: container-smoke.sh agent HOST_IMAGE BASE_IMAGE IMAGE AGENT VERSION PHP_VERSION'
    check_agent "$1" "$2" "$3" "$4" "$5" "$6"
    ;;
  *)
    fail 'usage: container-smoke.sh host|base|agent ...'
    ;;
esac
