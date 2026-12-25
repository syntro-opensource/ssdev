/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const command = path.join(__dirname, 'ssdev.js');
const directories = [];

function fixture(mode = 'project') {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-proxy-')));
  directories.push(directory);
  const appDir = path.join(directory, 'app');
  const moduleDir = path.join(directory, 'module');
  const bin = path.join(directory, 'bin');
  [appDir, moduleDir, bin].forEach((folder) => fs.mkdirSync(folder, { recursive: true }));
  const record = path.join(directory, 'record.json');
  const updateRecord = path.join(directory, 'update-record.json');
  fs.writeFileSync(path.join(bin, 'record'), `#!/usr/bin/env node
const fs = require('fs');
let input = '';
if (process.env.SSDEV_TEST_READ_STDIN === '1') input = fs.readFileSync(0, 'utf8');
fs.writeFileSync(process.env.SSDEV_TEST_RECORD, JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  input,
  value: process.env.SSDEV_TEST_VALUE,
}));
process.stdout.write('child stdout' + input);
process.stderr.write('child stderr');
if (process.env.SSDEV_TEST_SIGNAL) process.kill(process.pid, process.env.SSDEV_TEST_SIGNAL);
process.exit(Number(process.env.SSDEV_TEST_EXIT || 0));
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ssdev-update-module-deps'), `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(process.env.SSDEV_TEST_UPDATE_RECORD, JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  mode: process.env.SSDEV_MODE,
}));
process.stdout.write('updater stdout');
process.stderr.write('updater stderr');
process.exit(Number(process.env.SSDEV_TEST_UPDATE_EXIT || 0));
`, { mode: 0o755 });
  return {
    directory,
    appDir,
    moduleDir,
    callerDir: mode === 'module' ? moduleDir : appDir,
    record,
    updateRecord,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      SSDEV_MODE: mode,
      SSDEV_PROJECT_DIR: mode === 'module' ? moduleDir : appDir,
      SSDEV_APP_DIR: appDir,
      SSDEV_APP_URL: 'http://host',
      SSDEV_MODULE_MODE: mode === 'module' ? '1' : '0',
      SSDEV_TEST_RECORD: record,
      SSDEV_TEST_UPDATE_RECORD: updateRecord,
      SSDEV_TEST_VALUE: 'value with spaces',
    },
  };
}

function run(fixtureData, args, options = {}) {
  return spawnSync(process.execPath, [command, ...args], {
    cwd: fixtureData.callerDir,
    env: fixtureData.env,
    encoding: 'utf8',
    ...options,
  });
}

function recorded(fixtureData) {
  return JSON.parse(fs.readFileSync(fixtureData.record, 'utf8'));
}

function runFromShell(fixtureData, args) {
  return spawnSync('sh', [
    '-c',
    '"$SSDEV_TEST_NODE" "$SSDEV_TEST_PROXY" "$@"\ntest "$PWD" = "$SSDEV_TEST_CALLER"',
    'sh',
    ...args,
  ], {
    cwd: fixtureData.callerDir,
    env: {
      ...fixtureData.env,
      SSDEV_TEST_NODE: process.execPath,
      SSDEV_TEST_PROXY: command,
      SSDEV_TEST_CALLER: fixtureData.callerDir,
    },
    encoding: 'utf8',
  });
}

afterEach(() => {
  directories.splice(0).forEach((directory) => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
});

test.each(['project', 'module'])('executes locally in the application directory in %s mode', (mode) => {
  const fixtureData = fixture(mode);
  const result = run(fixtureData, [
    'run', '--', 'record', 'argument with spaces', ';$HOME', '*', '"quoted"',
  ]);

  expect(result.status).toBe(0);
  expect(recorded(fixtureData)).toEqual({
    args: ['argument with spaces', ';$HOME', '*', '"quoted"'],
    cwd: fixtureData.appDir,
    input: '',
    value: 'value with spaces',
  });
  expect(result.stdout).toBe('child stdout');
  expect(result.stderr).toBe('child stderr');
});

test.each([
  { prefix: ['exec'] },
  { prefix: ['run', 'host'] },
  { prefix: ['exec', 'host'] },
])('supports the $prefix execution form without changing the caller directory', ({ prefix }) => {
  const fixtureData = fixture('module');
  const result = runFromShell(fixtureData, [...prefix, '--', 'record']);

  expect(result.status).toBe(0);
  expect(recorded(fixtureData).cwd).toBe(fixtureData.appDir);
});

test('forwards standard input and output without a shell', () => {
  const fixtureData = fixture();
  fixtureData.env.SSDEV_TEST_READ_STDIN = '1';
  const result = run(fixtureData, ['exec', '--', 'record'], { input: 'input with spaces\n' });

  expect(result.status).toBe(0);
  expect(recorded(fixtureData).input).toBe('input with spaces\n');
  expect(result.stdout).toBe('child stdoutinput with spaces\n');
});

test('propagates the executed command exit status', () => {
  const fixtureData = fixture();
  fixtureData.env.SSDEV_TEST_EXIT = '23';
  const result = run(fixtureData, ['exec', '--', 'record']);

  expect(result.status).toBe(23);
});

test('propagates the executed command signal', () => {
  const fixtureData = fixture();
  fixtureData.env.SSDEV_TEST_SIGNAL = 'SIGTERM';
  const result = run(fixtureData, ['exec', '--', 'record']);

  expect(result.signal).toBe('SIGTERM');
  expect(result.status).toBeNull();
});

test('reports commands that cannot be found', () => {
  const fixtureData = fixture();
  const result = run(fixtureData, ['exec', '--', 'ssdev-command-that-does-not-exist']);

  expect(result.status).toBe(127);
  expect(result.stderr).toContain('could not execute');
});

test('delegates module dependency updates to the existing command', () => {
  const fixtureData = fixture('module');
  fixtureData.env.SSDEV_TEST_UPDATE_EXIT = '17';
  const result = run(fixtureData, ['update-module-deps']);
  const invocation = JSON.parse(fs.readFileSync(fixtureData.updateRecord, 'utf8'));

  expect(result.status).toBe(17);
  expect(result.stdout).toBe('updater stdout');
  expect(result.stderr).toBe('updater stderr');
  expect(invocation).toEqual({ args: [], cwd: fixtureData.moduleDir, mode: 'module' });
});

test('rejects module dependency updates in project mode', () => {
  const fixtureData = fixture('project');
  const result = run(fixtureData, ['update-module-deps']);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('only available in module mode');
  expect(fs.existsSync(fixtureData.updateRecord)).toBe(false);
});

test('prints only the internal application URL', () => {
  const fixtureData = fixture();
  const result = run(fixtureData, ['url']);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe('http://host\n');
  expect(result.stderr).toBe('');
});

test.each([
  ['up'],
  ['serve'],
  ['down'],
  ['build'],
  ['pull'],
  ['unknown'],
])('rejects unsupported command %s', (name) => {
  const fixtureData = fixture();
  const result = run(fixtureData, [name]);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`The command 'ssdev ${name}' is not available inside an ssdev agent container`);
});

test('rejects execution in another service', () => {
  const fixtureData = fixture();
  const result = run(fixtureData, ['exec', 'database', '--', 'mysql']);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("the service 'database' is not available");
});

test.each([
  { args: [] },
  { args: ['run'] },
  { args: ['exec', '--'] },
  { args: ['run', 'host'] },
  { args: ['url', 'extra'] },
  { args: ['update-module-deps', 'extra'] },
])('rejects missing or invalid arguments: $args', ({ args }) => {
  const fixtureData = fixture();
  const result = run(fixtureData, args);

  expect(result.status).toBe(1);
  expect(result.stderr).toBeTruthy();
});

test('rejects invalid execution configuration', () => {
  const fixtureData = fixture();
  delete fixtureData.env.SSDEV_APP_DIR;
  const missing = run(fixtureData, ['exec', '--', 'record']);
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('SSDEV_APP_DIR');

  fixtureData.env.SSDEV_APP_DIR = path.join(fixtureData.directory, 'missing');
  expect(run(fixtureData, ['exec', '--', 'record']).status).toBe(1);

  fixtureData.env.SSDEV_APP_DIR = fixtureData.appDir;
  fixtureData.env.SSDEV_MODE = 'invalid';
  const result = run(fixtureData, ['exec', '--', 'record']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('SSDEV_MODE');
});

test('rejects missing or malformed application URLs', () => {
  const fixtureData = fixture();
  delete fixtureData.env.SSDEV_APP_URL;
  expect(run(fixtureData, ['url']).status).toBe(1);

  fixtureData.env.SSDEV_APP_URL = 'not a URL';
  const result = run(fixtureData, ['url']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('SSDEV_APP_URL');
});

test('help describes the container-local execution context', () => {
  const fixtureData = fixture();
  const result = run(fixtureData, ['--help']);

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('current agent container');
  expect(result.stdout).toContain('SSDEV_APP_DIR');
  expect(result.stdout).toContain('update-module-deps');
  expect(result.stdout).toContain('No Docker');
});
