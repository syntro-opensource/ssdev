#!/usr/bin/env bash
# First-payload verification for Pi and OpenCode against a local
# OpenAI-compatible mock provider. Requires built agent images
# (ssdev-agent-pi:test, ssdev-agent-opencode:test) and node on the host.
# Copilot needs GitHub authentication and is verified manually.
set -eu

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
log="$workdir/requests.log"

cat > "$workdir/mock.js" <<'EOF'
const http = require('http');
const fs = require('fs');
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    fs.appendFileSync(process.env.MOCK_LOG, `${req.method} ${req.url}\n${body}\n===REQ===\n`);
    if (req.url.includes('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-mock', object: 'chat.completion', created: 0, model: 'mock-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'mock reply' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
}).listen(8765, '0.0.0.0');
EOF

MOCK_LOG="$log" node "$workdir/mock.js" &
mock_pid=$!
trap 'kill $mock_pid; rm -rf "$workdir"' EXIT
sleep 1

mkdir -p "$workdir/pi-home/.pi/agent" "$workdir/pi-proj/.pi" "$workdir/oc-home/.config/opencode"
# mktemp -d is mode 0700; containers run as UID 1000 and must read/write mounts.
chmod 755 "$workdir"
chmod -R 777 "$workdir/pi-home" "$workdir/pi-proj" "$workdir/oc-home"
printf '{"providers":{"mock":{"baseUrl":"http://host.docker.internal:8765/v1","api":"openai-completions","apiKey":"mock","models":[{"id":"mock-model"}]}}}' > "$workdir/pi-home/.pi/agent/models.json"
printf '{"defaultProjectTrust":"always"}' > "$workdir/pi-home/.pi/agent/settings.json"
printf 'PROJECT-APPEND-MARKER-214\n' > "$workdir/pi-proj/.pi/APPEND_SYSTEM.md"
printf '{"provider":{"mock":{"npm":"@ai-sdk/openai-compatible","name":"Mock","options":{"baseURL":"http://host.docker.internal:8765/v1","apiKey":"mock"},"models":{"mock-model":{"name":"Mock Model"}}}}}' > "$workdir/oc-home/.config/opencode/opencode.json"

run_pi() {
  : > "$log"
  docker run --rm --add-host=host.docker.internal:host-gateway -v "$workdir/pi-proj:/workspace" -v "$workdir/pi-home:/home/agent" \
    -e SSDEV_MODE="$1" -e SSDEV_PROJECT_DIR="$2" -e SSDEV_APP_DIR="$3" \
    -e SSDEV_VENDOR_DIR="$3/vendor" -e SSDEV_BIN_DIR="$3/vendor/bin" -e SSDEV_APP_URL=http://host \
    ssdev-agent-pi:test pi -p --model mock/mock-model 'say hi' >/dev/null 2>&1 || true
}

run_opencode() {
  : > "$log"
  docker run --rm --add-host=host.docker.internal:host-gateway -v "$workdir/oc-home:/home/agent" \
    -e SSDEV_MODE="$1" -e SSDEV_PROJECT_DIR="$2" -e SSDEV_APP_DIR="$3" \
    -e SSDEV_VENDOR_DIR="$3/vendor" -e SSDEV_BIN_DIR="$3/vendor/bin" -e SSDEV_APP_URL=http://host \
    ssdev-agent-opencode:test opencode run --model mock/mock-model 'say hi' >/dev/null 2>&1 || true
}

# Assert a marker appears exactly once in the first chat-completion request.
first_request_has_once() {
  [ "$(awk 'BEGIN { RS = "===REQ===" } /\/chat\/completions/ && !/You name conversations/ && !done { print; done = 1 }' "$log" | grep -oF "$1" | wc -l)" -eq 1 ]
}

run_pi module /workspace /var/www/html
first_request_has_once 'PROJECT-APPEND-MARKER-214' || { echo 'Pi: project APPEND_SYSTEM.md missing/duplicate in first payload'; exit 1; }
first_request_has_once 'SSDEV_MODE=module' || { echo 'Pi: module context missing/duplicate in first payload'; exit 1; }

run_pi project /var/www/html /var/www/html
first_request_has_once 'SSDEV_MODE=project' || { echo 'Pi: project context missing/duplicate in first payload'; exit 1; }

# Existing project instruction files coexist with the generated context.
printf 'AGENTS-MARKER-214\n' > "$workdir/pi-proj/AGENTS.md"
run_pi module /workspace /var/www/html
first_request_has_once 'AGENTS-MARKER-214' || { echo 'Pi: existing AGENTS.md missing from first payload'; exit 1; }
first_request_has_once 'SSDEV_MODE=module' || { echo 'Pi: context missing/duplicate alongside AGENTS.md'; exit 1; }

run_opencode module /workspace /var/www/html
first_request_has_once 'SSDEV_MODE=module' || { echo 'OpenCode: module context missing/duplicate in first payload'; exit 1; }

run_opencode project /var/www/html /var/www/html
first_request_has_once 'SSDEV_MODE=project' || { echo 'OpenCode: project context missing/duplicate in first payload'; exit 1; }

echo 'agent-context first-payload checks passed'
