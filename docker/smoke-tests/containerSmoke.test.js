/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const smokeScript = fs.readFileSync(path.join(__dirname, 'container-smoke.sh'), 'utf8');
const functionDefinitions = smokeScript.slice(0, smokeScript.indexOf('case "$mode" in'));
const temporaryDirectories = [];

function makeWorkspace() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-smoke-test-'));
  temporaryDirectories.push(directory);
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    'const args = process.argv.slice(2);',
    "fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(args) + '\\n');",
    "if (args[0] === 'run' && process.env.MISSING_IMAGE === '1') {",
    "  if (!args.includes('--pull=never')) fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(['implicit-pull']) + '\\n');",
    "  process.exit(args.includes('--pull=never') ? 1 : 0);",
    '}',
    'process.exit(0);',
  ].join('\n'), { mode: 0o755 });
  return { directory, bin, dockerLog: path.join(directory, 'docker.log') };
}

function runFunctions(workspace, invocation, pull = '0') {
  // A script file keeps BASH_SOURCE set when the shell uses nounset mode.
  const scriptPath = path.join(workspace.directory, 'smoke-functions.sh');
  fs.writeFileSync(scriptPath, `${functionDefinitions}\n${invocation}`);
  return spawnSync('bash', [scriptPath], {
    cwd: workspace.directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${workspace.bin}:${process.env.PATH}`,
      DOCKER_LOG: workspace.dockerLog,
      SSDEV_SMOKE_PULL: pull,
      MISSING_IMAGE: '1',
    },
  });
}

function dockerCalls(workspace) {
  if (!fs.existsSync(workspace.dockerLog)) return [];
  return fs.readFileSync(workspace.dockerLog, 'utf8').trim().split('\n').filter(Boolean)
    .map(JSON.parse);
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test('prevents implicit pulls and fails for a missing local image when pulls are disabled', () => {
  const workspace = makeWorkspace();

  const result = runFunctions(workspace, 'run_php_metadata linux/amd64 example/image "$tmp_dir/metadata.json"');

  expect(result.status).not.toBe(0);
  const calls = dockerCalls(workspace);
  expect(calls.find((call) => call[0] === 'run')).toContain('--pull=never');
  expect(calls.some((call) => call[0] === 'pull' || call[0] === 'implicit-pull')).toBe(false);
});

test('preserves the opt-in pull behavior', () => {
  const workspace = makeWorkspace();

  const result = runFunctions(workspace, 'run_php_metadata linux/amd64 example/image "$tmp_dir/metadata.json"', '1');

  expect(result.status).toBe(0);
  expect(dockerCalls(workspace).find((call) => call[0] === 'run')).not.toContain('--pull=never');
});

test('retains the explicit fallback pull when enabled', () => {
  const workspace = makeWorkspace();

  const result = runFunctions(workspace, 'pull_image linux/amd64 example/image', '1');

  expect(result.status).toBe(0);
  expect(dockerCalls(workspace)).toContainEqual(['pull', '--platform', 'linux/amd64', 'example/image']);
});
