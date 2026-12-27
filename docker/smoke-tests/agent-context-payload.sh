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
    fs.appendFileSync(process.env.MOCK_LOG, `${req.method} ${req.url}\n${body}\n---\n`);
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
printf '{"providers":{"mock":{"baseUrl":"http://host.docker.internal:8765/v1","api":"openai-completions","apiKey":"mock","models":[{"id":"mock-model"}]}}}' > "$workdir/pi-home/.pi/agent/models.json"
printf '{"defaultProjectTrust":"always"}' > "$workdir/pi-home/.pi/agent/settings.json"
printf 'PROJECT-APPEND-MARKER-214\n' > "$workdir/pi-proj/.pi/APPEND_SYSTEM.md"
printf '{"provider":{"mock":{"npm":"@ai-sdk/openai-compatible","name":"Mock","options":{"baseURL":"http://host.docker.internal:8765/v1","apiKey":"mock"},"models":{"mock-model":{"name":"Mock Model"}}}}}' > "$workdir/oc-home/.config/opencode/opencode.json"

ssdev_env=(
  -e SSDEV_MODE=module
  -e SSDEV_PROJECT_DIR=/workspace
  -e SSDEV_APP_DIR=/var/www/html
  -e SSDEV_VENDOR_DIR=/var/www/html/vendor
  -e SSDEV_BIN_DIR=/var/www/html/vendor/bin
  -e SSDEV_APP_URL=http://host
)

docker run --rm -v "$workdir/pi-proj:/workspace" -v "$workdir/pi-home:/home/agent" "${ssdev_env[@]}" \
  ssdev-agent-pi:test pi -p --model mock/mock-model 'say hi' >/dev/null 2>&1 || true
grep -q 'PROJECT-APPEND-MARKER-214' "$log" || { echo 'Pi: project APPEND_SYSTEM.md missing from first payload'; exit 1; }
grep -q 'ssdev Development Environment' "$log" || { echo 'Pi: ssdev context missing from first payload'; exit 1; }

docker run --rm -v "$workdir/oc-home:/home/agent" "${ssdev_env[@]}" \
  ssdev-agent-opencode:test opencode run --model mock/mock-model 'say hi' >/dev/null 2>&1 || true
grep -q 'ssdev Development Environment' "$log" || { echo 'OpenCode: ssdev context missing from first payload'; exit 1; }

echo 'agent-context first-payload checks passed'
