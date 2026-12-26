/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installAgentContext } = require('./agentStart');

const startScript = path.join(__dirname, 'agentStart.js');
const wrapper = path.join(__dirname, 'ssdev-agent.sh');
const directories = [];

function fixture() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-start-')));
  directories.push(directory);
  const home = path.join(directory, 'home');
  const tmpdir = path.join(directory, 'tmp');
  fs.mkdirSync(home);
  fs.mkdirSync(tmpdir);
  return {
    home,
    tmpdir,
    env: {
      SSDEV_MODE: 'module',
      SSDEV_PROJECT_DIR: '/workspace/module',
      SSDEV_APP_DIR: '/var/www/html',
      SSDEV_VENDOR_DIR: '/var/www/html/vendor',
      SSDEV_BIN_DIR: '/var/www/html/vendor/bin',
      SSDEV_APP_URL: 'http://host',
      HOME: home,
      TMPDIR: tmpdir,
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
    },
  };
}

afterAll(() => {
  directories.forEach((directory) => fs.rmSync(directory, { recursive: true, force: true }));
});

test('pi receives the context as APPEND_SYSTEM.md in the agent directory', () => {
  const { home, env } = fixture();

  const result = installAgentContext('pi', env);

  expect(result.file).toBe(path.join(home, '.pi', 'agent', 'APPEND_SYSTEM.md'));
  expect(fs.readFileSync(result.file, 'utf8')).toContain('# ssdev Development Environment');
});

test('opencode receives the context as the global AGENTS.md', () => {
  const { home, env } = fixture();

  const result = installAgentContext('opencode', env);

  expect(result.file).toBe(path.join(home, '.config', 'opencode', 'AGENTS.md'));
  expect(fs.readFileSync(result.file, 'utf8')).toContain('SSDEV_MODE=module');
});

test('copilot receives a container-local instructions file', () => {
  const { tmpdir, env } = fixture();

  const result = installAgentContext('copilot', env);

  expect(result.file).toBe(path.join(tmpdir, 'ssdev', 'agent-context', 'copilot', 'AGENTS.md'));
  expect(fs.readFileSync(result.file, 'utf8')).toContain('SSDEV_APP_URL=http://host');
});

test('restarting an agent replaces the context instead of appending it again', () => {
  const { env } = fixture();

  const first = installAgentContext('opencode', env);
  installAgentContext('opencode', env);

  const content = fs.readFileSync(first.file, 'utf8');
  expect(content.match(/# ssdev Development Environment/g)).toHaveLength(1);
});

test('unknown agents are rejected', () => {
  const { env } = fixture();

  expect(() => installAgentContext('gemini', env)).toThrow(/Unknown coding agent/);
});

test('a missing HOME reports the runtime variable instead of a path type error', () => {
  const { env } = fixture();
  delete env.HOME;

  expect(() => installAgentContext('pi', env)).toThrow(/HOME is not set/);
});

test('copilot falls back to /tmp when TMPDIR is unset', () => {
  const { env } = fixture();
  delete env.TMPDIR;

  let result;
  try {
    result = installAgentContext('copilot', env);
  } catch (error) {
    if (error.code === 'EACCES') return; // shared runner owns /tmp/ssdev
    throw error;
  }
  try {
    expect(result.file.startsWith(path.join('/tmp', 'ssdev', 'agent-context', 'copilot'))).toBe(true);
  } finally {
    fs.rmSync(result.file, { force: true });
  }
});

test('relative HOME or TMPDIR values are rejected instead of writing into the checkout', () => {
  const relativeHome = { ...fixture().env, HOME: 'relative/home' };
  const relativeTmpdir = { ...fixture().env, TMPDIR: 'relative/tmp' };

  expect(() => installAgentContext('opencode', relativeHome)).toThrow(/absolute paths/);
  expect(() => installAgentContext('copilot', relativeTmpdir)).toThrow(/absolute paths/);
});

test('HOME or TMPDIR overrides pointing into the mounted directories are rejected', () => {
  const appHome = { ...fixture().env, HOME: '/var/www/html' };
  const traversingHome = { ...fixture().env, HOME: '/var/www/html/../html' };
  const projectTmpdir = { ...fixture().env, TMPDIR: '/workspace/module/tmp' };

  expect(() => installAgentContext('pi', appHome)).toThrow(/mounted ssdev directories/);
  expect(() => installAgentContext('opencode', traversingHome)).toThrow(/mounted ssdev directories/);
  expect(() => installAgentContext('copilot', projectTmpdir)).toThrow(/mounted ssdev directories/);
});

test('an existing symbolic link at the context path is refused', () => {
  const { home, env } = fixture();
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  fs.symlinkSync('/var/www/html/agent-context.md', path.join(home, '.pi', 'agent', 'APPEND_SYSTEM.md'));

  expect(() => installAgentContext('pi', env)).toThrow(/symbolic link/);
});

test('the wrapper delivers the context once and execs the agent with all arguments', () => {
  const fixtureDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-wrapper-')));
  directories.push(fixtureDir);
  const bin = path.join(fixtureDir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'copilot'), [
    '#!/usr/bin/env bash',
    'printf \'%s\\n\' "${COPILOT_CUSTOM_INSTRUCTIONS_DIRS:-none}"', // eslint-disable-line no-template-curly-in-string
    'printf \'%s\\n\' "$*"',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'pi'), [
    '#!/usr/bin/env bash',
    'printf \'%s\\n\' "$(cat "$HOME/.pi/agent/APPEND_SYSTEM.md")" | head -n 1',
    'printf \'%s\\n\' "$*"',
  ].join('\n'), { mode: 0o755 });
  const copilotFixture = fixture();
  const piFixture = fixture();

  const copilot = spawnSync('/usr/bin/env', ['bash', wrapper, 'copilot', '--prompt', 'implement the feature'], {
    cwd: fixtureDir,
    encoding: 'utf8',
    env: { ...copilotFixture.env, PATH: `${bin}:${copilotFixture.env.PATH}`, SSDEV_AGENT_START_JS: startScript },
  });
  const pi = spawnSync('/usr/bin/env', ['bash', wrapper, 'pi', '--print', 'explain'], {
    cwd: fixtureDir,
    encoding: 'utf8',
    env: { ...piFixture.env, PATH: `${bin}:${piFixture.env.PATH}`, SSDEV_AGENT_START_JS: startScript },
  });
  const spacedTmpdir = path.join(copilotFixture.tmpdir, 'with space');
  const copilotSpaced = spawnSync('/usr/bin/env', ['bash', wrapper, 'copilot', '--prompt', 'x'], {
    cwd: fixtureDir,
    encoding: 'utf8',
    env: {
      ...copilotFixture.env,
      TMPDIR: spacedTmpdir,
      PATH: `${bin}:${copilotFixture.env.PATH}`,
      SSDEV_AGENT_START_JS: startScript,
    },
  });

  expect(copilot.status).toBe(0);
  expect(copilot.stdout)
    .toBe(`${path.join(copilotFixture.tmpdir, 'ssdev', 'agent-context', 'copilot')}\n--prompt implement the feature\n`);
  expect(fs.existsSync(path.join(copilotFixture.home, '.pi'))).toBe(false);
  expect(pi.status).toBe(0);
  expect(pi.stdout).toBe('# ssdev Development Environment\n--print explain\n');
  expect(copilotSpaced.status).toBe(0);
  expect(copilotSpaced.stdout)
    .toBe(`${path.join(spacedTmpdir, 'ssdev', 'agent-context', 'copilot')}\n--prompt x\n`);
});

test('the wrapper still starts the agent when the runtime variables are missing', () => {
  const fixtureDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-unset-')));
  directories.push(fixtureDir);
  const bin = path.join(fixtureDir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'opencode'), '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'copilot'), [
    '#!/usr/bin/env bash',
    'printf \'%s\\n\' "${COPILOT_CUSTOM_INSTRUCTIONS_DIRS:-unset}"', // eslint-disable-line no-template-curly-in-string
  ].join('\n'), { mode: 0o755 });
  const { home, tmpdir, env } = fixture();
  ['SSDEV_MODE', 'SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR', 'SSDEV_VENDOR_DIR', 'SSDEV_BIN_DIR', 'SSDEV_APP_URL']
    .forEach((name) => delete env[name]);

  const result = spawnSync('/usr/bin/env', ['bash', wrapper, 'opencode', '--version'], {
    encoding: 'utf8',
    env: { ...env, PATH: `${bin}:${env.PATH}`, SSDEV_AGENT_START_JS: startScript },
  });
  const copilot = spawnSync('/usr/bin/env', ['bash', wrapper, 'copilot'], {
    encoding: 'utf8',
    env: { ...env, PATH: `${bin}:${env.PATH}`, SSDEV_AGENT_START_JS: startScript },
  });

  expect(result.status).toBe(0);
  expect(result.stderr).toContain('starting without the generated context');
  expect(result.stdout).toContain('--version');
  expect(fs.existsSync(path.join(home, '.config'))).toBe(false);
  expect(fs.existsSync(path.join(tmpdir, 'ssdev'))).toBe(false);
  expect(copilot.status).toBe(0);
  expect(copilot.stdout).toBe('unset\n');
});
