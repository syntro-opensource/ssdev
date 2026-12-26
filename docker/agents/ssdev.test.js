/* eslint-env jest */
const { spawn, spawnSync } = require('child_process');
const { once } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const command = path.join(__dirname, 'ssdev.sh');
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
  fs.writeFileSync(path.join(bin, 'sleeper'), `#!/usr/bin/env node
const fs = require('fs');
['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((signal) => {
  process.on(signal, () => {
    fs.writeFileSync(process.env.SSDEV_TEST_EXIT_FILE, signal);
    process.exit(Number(process.env.SSDEV_TEST_SIGNAL_EXIT || 0));
  });
});
fs.writeFileSync(process.env.SSDEV_TEST_PID_FILE, String(process.pid));
setInterval(() => {}, 1000);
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

function runWithProxy(proxyCommand, fixtureData, args, options = {}) {
  return spawnSync('bash', [proxyCommand, ...args], {
    cwd: fixtureData.callerDir,
    env: fixtureData.env,
    encoding: 'utf8',
    ...options,
  });
}

function run(fixtureData, args, options = {}) {
  return runWithProxy(command, fixtureData, args, options);
}

function installedProxy(fixtureData) {
  const proxyCommand = path.join(fixtureData.directory, 'ssdev.sh');
  const localUpdater = path.join(fixtureData.directory, 'ssdev-update-module-deps');
  fs.copyFileSync(command, proxyCommand);
  fs.copyFileSync(path.join(__dirname, 'ssdev.js'), path.join(fixtureData.directory, 'ssdev.js'));
  fs.copyFileSync(path.join(fixtureData.directory, 'bin', 'ssdev-update-module-deps'), localUpdater);
  fs.chmodSync(localUpdater, 0o755);
  return proxyCommand;
}

function recorded(fixtureData) {
  return JSON.parse(fs.readFileSync(fixtureData.record, 'utf8'));
}

function killProcess(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function waitFor(predicate, message, timeout = 2000) {
  const deadline = Date.now() + timeout;
  function check() {
    if (predicate()) return Promise.resolve();
    if (Date.now() >= deadline) return Promise.reject(new Error(message));
    return new Promise((resolve) => { setTimeout(resolve, 20); }).then(check);
  }
  return check();
}

function runFromShell(fixtureData, args) {
  return spawnSync('sh', [
    '-c',
    'bash "$SSDEV_TEST_PROXY" "$@"\ntest "$PWD" = "$SSDEV_TEST_CALLER"',
    'sh',
    ...args,
  ], {
    cwd: fixtureData.callerDir,
    env: {
      ...fixtureData.env,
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
    'run', '--', 'record', 'argument with spaces', ';$HOME', '*', '"quoted"', '--',
  ]);

  expect(result.status).toBe(0);
  expect(recorded(fixtureData)).toEqual({
    args: ['argument with spaces', ';$HOME', '*', '"quoted"', '--'],
    cwd: fixtureData.appDir,
    input: '',
    value: 'value with spaces',
  });
  expect(result.stdout).toBe('child stdout');
  expect(result.stderr).toBe('child stderr');
});

test('aligns child cwd and PWD in module mode without changing ssdev environment', () => {
  const fixtureData = fixture('module');
  fixtureData.env.PWD = fixtureData.moduleDir;
  const result = run(fixtureData, [
    'exec', '--', process.execPath, '-e',
    'process.stdout.write(JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD, project: process.env.SSDEV_PROJECT_DIR }))',
  ]);

  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    cwd: fixtureData.appDir,
    pwd: fixtureData.appDir,
    project: fixtureData.moduleDir,
  });
});

test('ignores CDPATH for a relative application directory', () => {
  const fixtureData = fixture();
  const cdpath = path.join(fixtureData.directory, 'cdpath');
  fs.mkdirSync(path.join(cdpath, 'app'), { recursive: true });
  fixtureData.env.SSDEV_APP_DIR = 'app';
  fixtureData.env.CDPATH = cdpath;
  const result = run(fixtureData, [
    'exec', '--', process.execPath, '-e',
    'process.stdout.write(JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD }))',
  ], { cwd: fixtureData.directory });

  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    cwd: fixtureData.appDir,
    pwd: fixtureData.appDir,
  });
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

test.each(['SIGINT', 'SIGTERM', 'SIGHUP'])('delivers %s sent to the executed process', async (signal) => {
  const fixtureData = fixture();
  const pidFile = path.join(fixtureData.directory, 'child.pid');
  const exitFile = path.join(fixtureData.directory, 'child-exit');
  fixtureData.env.SSDEV_TEST_PID_FILE = pidFile;
  fixtureData.env.SSDEV_TEST_EXIT_FILE = exitFile;
  const proxy = spawn('bash', [command, 'exec', '--', 'sleeper'], {
    cwd: fixtureData.callerDir,
    env: fixtureData.env,
    stdio: 'ignore',
  });
  const exited = once(proxy, 'exit');
  let childPid;
  try {
    await waitFor(() => fs.existsSync(pidFile), 'child did not start');
    childPid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(proxy.pid).toBe(childPid);
    proxy.kill(signal);
    await exited;
    await waitFor(() => fs.existsSync(exitFile), `child did not receive ${signal}`, 1000);
    expect(fs.readFileSync(exitFile, 'utf8')).toBe(signal);
  } finally {
    if (childPid) killProcess(childPid, 'SIGKILL');
    if (proxy.exitCode === null && proxy.signalCode === null) proxy.kill('SIGKILL');
  }
});

test('preserves the child exit status when it handles SIGTERM', async () => {
  const fixtureData = fixture();
  const pidFile = path.join(fixtureData.directory, 'child.pid');
  const exitFile = path.join(fixtureData.directory, 'child-exit');
  fixtureData.env.SSDEV_TEST_PID_FILE = pidFile;
  fixtureData.env.SSDEV_TEST_EXIT_FILE = exitFile;
  fixtureData.env.SSDEV_TEST_SIGNAL_EXIT = '42';
  const proxy = spawn('bash', [command, 'exec', '--', 'sleeper'], {
    cwd: fixtureData.callerDir,
    env: fixtureData.env,
    stdio: 'ignore',
  });
  const exited = once(proxy, 'exit');
  let childPid;
  try {
    await waitFor(() => fs.existsSync(pidFile), 'child did not start');
    childPid = Number(fs.readFileSync(pidFile, 'utf8'));
    proxy.kill('SIGTERM');
    const [status, signal] = await exited;
    expect(status).toBe(42);
    expect(signal).toBeNull();
    expect(fs.readFileSync(exitFile, 'utf8')).toBe('SIGTERM');
  } finally {
    if (childPid) killProcess(childPid, 'SIGKILL');
    if (proxy.exitCode === null && proxy.signalCode === null) proxy.kill('SIGKILL');
  }
});

test('propagates SIGPIPE from a closed output pipeline without delay', async () => {
  const fixtureData = fixture();
  const proxy = spawn('bash', [command, 'exec', '--', 'yes', 'x'], {
    cwd: fixtureData.callerDir,
    env: fixtureData.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(proxy, 'exit');
  const started = Date.now();
  let output = false;
  proxy.stdout.on('data', () => { output = true; });
  try {
    await waitFor(() => output, 'child produced no output');
    proxy.stdout.destroy();
    const [status, signal] = await exited;
    expect(status).toBeNull();
    expect(signal).toBe('SIGPIPE');
    expect(Date.now() - started).toBeLessThan(1000);
  } finally {
    proxy.stdout.destroy();
    proxy.stderr.destroy();
    if (proxy.exitCode === null && proxy.signalCode === null) proxy.kill('SIGKILL');
  }
});

test('reports commands that cannot be found', () => {
  const fixtureData = fixture();
  const result = run(fixtureData, ['exec', '--', 'ssdev-command-that-does-not-exist']);

  expect(result.status).toBe(127);
  expect(result.stderr).toContain('ssdev-command-that-does-not-exist');
});

test('returns 126 for a non-executable command', () => {
  const fixtureData = fixture();
  fs.writeFileSync(path.join(fixtureData.appDir, 'not-executable'), '');
  const result = run(fixtureData, ['exec', '--', './not-executable']);

  expect(result.status).toBe(126);
  expect(result.stderr).toContain('not-executable');
});

test('resolves relative commands from SSDEV_APP_DIR', () => {
  const fixtureData = fixture();
  const binDir = path.join(fixtureData.appDir, 'vendor', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'phpunit'), [
    '#!/bin/sh',
    'test "$PWD" = "$SSDEV_APP_DIR"',
  ].join('\n'), { mode: 0o755 });
  const result = run(fixtureData, ['exec', '--', 'vendor/bin/phpunit']);

  expect(result.status).toBe(0);
});

test('allows option-like command names after the separator', () => {
  const fixtureData = fixture();
  fs.writeFileSync(path.join(fixtureData.directory, 'bin', '--help'), '#!/bin/sh\nexit 0\n', {
    mode: 0o755,
  });
  const result = run(fixtureData, ['run', '--', '--help']);

  expect(result.status).toBe(0);
});

test('delegates module dependency updates to the existing command', () => {
  const fixtureData = fixture('module');
  fixtureData.env.SSDEV_TEST_UPDATE_EXIT = '17';
  const result = runWithProxy(installedProxy(fixtureData), fixtureData, ['update-module-deps']);
  const invocation = JSON.parse(fs.readFileSync(fixtureData.updateRecord, 'utf8'));

  expect(result.status).toBe(17);
  expect(result.stdout).toBe('updater stdout');
  expect(result.stderr).toBe('updater stderr');
  expect(invocation).toEqual({ args: [], cwd: fixtureData.moduleDir, mode: 'module' });
});

test('delegates updates from a different caller directory', () => {
  const fixtureData = fixture('module');
  const result = runWithProxy(installedProxy(fixtureData), fixtureData, ['update-module-deps'], {
    cwd: fixtureData.appDir,
  });
  const invocation = JSON.parse(fs.readFileSync(fixtureData.updateRecord, 'utf8'));

  expect(result.status).toBe(0);
  expect(invocation.cwd).toBe(fixtureData.appDir);
});

test('uses the updater beside the installed proxy instead of PATH', () => {
  const fixtureData = fixture('module');
  const proxyCommand = installedProxy(fixtureData);
  fixtureData.env.PATH = [
    path.dirname(process.execPath), '/usr/bin', '/bin',
  ].join(path.delimiter);
  const result = runWithProxy(proxyCommand, fixtureData, ['update-module-deps']);

  expect(result.status).toBe(0);
  expect(fs.existsSync(fixtureData.updateRecord)).toBe(true);
});

test.each([
  { mode: 'module', marker: '0', message: 'SSDEV_MODULE_MODE' },
  { mode: 'project', marker: '1', message: 'only available in module mode' },
])('rejects drifted module environment: $mode/$marker', ({ mode, marker, message }) => {
  const fixtureData = fixture(mode);
  fixtureData.env.SSDEV_MODULE_MODE = marker;
  const result = run(fixtureData, ['update-module-deps']);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
  expect(fs.existsSync(fixtureData.updateRecord)).toBe(false);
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

test('preserves a module URL with a port and path', () => {
  const fixtureData = fixture('module');
  fixtureData.env.SSDEV_APP_URL = 'http://host:8080/base';
  const result = run(fixtureData, ['url']);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe('http://host:8080/base\n');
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

  const withoutSeparator = run(fixtureData, ['exec', 'database', 'mysql']);
  expect(withoutSeparator.status).toBe(1);
  expect(withoutSeparator.stderr).toContain("the service 'database' is not available");
});

test('reports a repeated host alias as a missing separator', () => {
  const fixtureData = fixture();
  const result = run(fixtureData, ['run', 'host', 'host', '--', 'true']);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("expected '--' immediately after the host alias");
});

test.each([
  { args: [] },
  { args: ['run'] },
  { args: ['exec', '--'] },
  { args: ['run', 'host'] },
  { args: ['url', 'extra'] },
  { args: ['--help', 'extra'] },
  { args: ['help', 'extra'] },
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
  expect(run(fixtureData, ['url']).status).toBe(1);
  expect(run(fixtureData, ['--help']).status).toBe(1);

  delete fixtureData.env.SSDEV_MODE;
  expect(run(fixtureData, ['url']).status).toBe(1);
  expect(run(fixtureData, ['--help']).status).toBe(1);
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
