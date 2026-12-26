/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installAgentContext, parseMountInfo } = require('./agentStart');

const startScript = path.join(__dirname, 'agentStart.js');
const wrapper = path.join(__dirname, 'ssdev-agent.sh');
const directories = [];

function fixture(envOverrides = {}) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-start-')));
  directories.push(directory);
  const home = path.join(directory, 'home');
  const tmpdir = path.join(directory, 'tmp');
  const moduleDir = path.join(directory, 'module');
  const appDir = path.join(directory, 'app');
  [home, tmpdir, moduleDir, appDir].forEach((folder) => fs.mkdirSync(folder));
  return {
    directory,
    home,
    tmpdir,
    moduleDir,
    appDir,
    env: {
      SSDEV_MODE: 'module',
      SSDEV_PROJECT_DIR: moduleDir,
      SSDEV_APP_DIR: appDir,
      SSDEV_VENDOR_DIR: `${appDir}/vendor`,
      SSDEV_BIN_DIR: `${appDir}/vendor/bin`,
      SSDEV_APP_URL: 'http://host',
      HOME: home,
      TMPDIR: tmpdir,
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
      ...envOverrides,
    },
  };
}

afterAll(() => {
  directories.forEach((directory) => fs.rmSync(directory, { recursive: true, force: true }));
});

function runWrapper(env, args, bin) {
  return spawnSync('/usr/bin/env', ['bash', wrapper, ...args], {
    encoding: 'utf8',
    env: { ...env, PATH: `${bin}:${env.PATH}`, SSDEV_AGENT_START_JS: startScript },
  });
}

function makeStub(bin, name, script) {
  fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
}

function stubBin() {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-bin-'));
  directories.push(bin);
  return bin;
}

test('pi receives the context as a per-run file without touching the user agent directory', () => {
  const { home, tmpdir, env } = fixture();

  const { value } = installAgentContext('pi', env);

  expect(value).toBe(path.join(tmpdir, 'ssdev', 'agent-context', 'pi', 'system.md'));
  expect(fs.readFileSync(value, 'utf8')).toContain('# ssdev Development Environment');
  expect(fs.existsSync(path.join(home, '.pi'))).toBe(false);
});

test('restarting pi replaces the context instead of appending it again', () => {
  const { env } = fixture();

  const first = installAgentContext('pi', env);
  installAgentContext('pi', env);

  expect(fs.readFileSync(first.value, 'utf8').match(/# ssdev Development Environment/g)).toHaveLength(1);
});

test('copilot uses an instructions file and keeps existing instruction directories', () => {
  const { tmpdir, env } = fixture({ COPILOT_CUSTOM_INSTRUCTIONS_DIRS: '/custom/a, /custom/b' });

  const { value } = installAgentContext('copilot', env);

  const dir = path.join(tmpdir, 'ssdev', 'agent-context', 'copilot');
  expect(value).toBe(`${dir},/custom/a,/custom/b`);
  expect(fs.readFileSync(path.join(dir, 'ssdev.instructions.md'), 'utf8')).toContain('SSDEV_MODE=module');
});

test('opencode gets a merged config and the user config document is never modified', () => {
  const { directory, tmpdir, env } = fixture();
  const userConfig = path.join(directory, 'user-opencode.json');
  fs.writeFileSync(userConfig, JSON.stringify({ instructions: ['~/user.md'], model: 'x/y' }));

  const { value } = installAgentContext('opencode', { ...env, OPENCODE_CONFIG: userConfig });

  expect(value).toBe(path.join(tmpdir, 'ssdev', 'agent-context', 'opencode', 'opencode.json'));
  const config = JSON.parse(fs.readFileSync(value, 'utf8'));
  expect(config.model).toBe('x/y');
  expect(config.instructions).toEqual([
    '~/user.md',
    path.join(tmpdir, 'ssdev', 'agent-context', 'opencode', 'ssdev-development.md'),
  ]);
  expect(JSON.parse(fs.readFileSync(userConfig, 'utf8')).model).toBe('x/y');
  expect(fs.readFileSync(config.instructions[1], 'utf8')).toContain('SSDEV_MODE=module');
});

test('opencode without an existing config gets the ssdev config only', () => {
  const { env } = fixture();

  const { value } = installAgentContext('opencode', env);

  const config = JSON.parse(fs.readFileSync(value, 'utf8'));
  expect(config.instructions).toHaveLength(1);
});

test('an unreadable or invalid OPENCODE_CONFIG fails the install', () => {
  const { directory, env } = fixture();
  const broken = path.join(directory, 'broken.json');
  fs.writeFileSync(broken, '[1,2]');
  const scalar = path.join(directory, 'scalar.json');
  fs.writeFileSync(scalar, JSON.stringify({ instructions: 'AGENTS.md' }));

  expect(() => installAgentContext('opencode', { ...env, OPENCODE_CONFIG: broken }))
    .toThrow(/JSON object/);
  expect(() => installAgentContext('opencode', { ...env, OPENCODE_CONFIG: scalar }))
    .toThrow(/instructions must be an array/);
  expect(() => installAgentContext('opencode', { ...env, OPENCODE_CONFIG: path.join(directory, 'missing.json') }))
    .toThrow(/ENOENT/);
});

test('the merged OpenCode config copy is owner-only', () => {
  const { directory, env } = fixture();
  const secretConfig = path.join(directory, 'secret.json');
  fs.writeFileSync(secretConfig, JSON.stringify({ apiKey: 'topsecret' }));

  const { value } = installAgentContext('opencode', { ...env, OPENCODE_CONFIG: secretConfig });

  // eslint-disable-next-line no-bitwise
  expect(fs.statSync(value).mode & 0o077).toBe(0);
  expect(fs.readFileSync(value, 'utf8')).toContain('topsecret');
});

test('an OPENCODE_CONFIG aliased to the generated config stays idempotent', () => {
  const { env } = fixture();

  const first = installAgentContext('opencode', env);
  const second = installAgentContext('opencode', { ...env, OPENCODE_CONFIG: first.value });
  const third = installAgentContext('opencode', { ...env, OPENCODE_CONFIG: first.value });

  expect(second.value).toBe(first.value);
  const config = JSON.parse(fs.readFileSync(third.value, 'utf8'));
  expect(config.instructions.filter((entry) => entry.endsWith('ssdev-development.md'))).toHaveLength(1);
});

test('a symlink at the generated OpenCode config path is refused', () => {
  const { tmpdir, appDir, env } = fixture();
  const dir = path.join(tmpdir, 'ssdev', 'agent-context', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(appDir, 'opencode.json'), path.join(dir, 'opencode.json'));

  expect(() => installAgentContext('opencode', env)).toThrow(/symbolic link/);
});

test('copilot reusing its own returned dirs stays idempotent', () => {
  const { env } = fixture({ COPILOT_CUSTOM_INSTRUCTIONS_DIRS: '/custom/a' });

  const first = installAgentContext('copilot', env);
  const second = installAgentContext('copilot', { ...env, COPILOT_CUSTOM_INSTRUCTIONS_DIRS: first.value });

  expect(second.value).toBe(first.value);
});

test('unknown agents are rejected', () => {
  const { env } = fixture();

  expect(() => installAgentContext('gemini', env)).toThrow(/Unknown coding agent/);
});

test('a missing HOME is irrelevant now that all context files live under TMPDIR', () => {
  const { env } = fixture();
  delete env.HOME;

  expect(() => installAgentContext('pi', env)).not.toThrow();
});

test('the wrapper forwards the user global Pi append and PI_CODING_AGENT_DIR', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, home, moduleDir } = fixture();
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'APPEND_SYSTEM.md'), '# user global\n');
  fs.mkdirSync(path.join(moduleDir, '.pi'));
  fs.writeFileSync(path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'), '# project addendum\n');

  const result = runWrapper(env, ['pi'], bin);

  expect(result.stdout).toBe(`${[
    '--append-system-prompt', path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md'),
    '--append-system-prompt', path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'),
    '--append-system-prompt', path.join(home, '.pi', 'agent', 'APPEND_SYSTEM.md'),
  ].join(' ')}\n`);

  const agentDir = path.join(home, 'custom-agent');
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(agentDir, 'APPEND_SYSTEM.md'), '# custom\n');
  const custom = runWrapper({ ...env, PI_CODING_AGENT_DIR: agentDir }, ['pi'], bin);

  expect(custom.stdout).toBe(`${[
    '--append-system-prompt', path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md'),
    '--append-system-prompt', path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'),
    '--append-system-prompt', path.join(agentDir, 'APPEND_SYSTEM.md'),
  ].join(' ')}\n`);
});

test('the wrapper respects Pi --no-approve for the project append only', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, moduleDir } = fixture();
  fs.mkdirSync(path.join(moduleDir, '.pi'));
  fs.writeFileSync(path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'), '# project addendum\n');

  const result = runWrapper(env, ['pi', '--no-approve'], bin);

  expect(result.stdout).toBe(`--append-system-prompt ${path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md')} --no-approve\n`);
});

test('the Pi scan honours --agent-dir, last trust flag and message position', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, home, moduleDir } = fixture();
  fs.mkdirSync(path.join(moduleDir, '.pi'));
  fs.writeFileSync(path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'), '# project addendum\n');
  const custom = path.join(home, 'custom-agent');
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, 'APPEND_SYSTEM.md'), '# custom global\n');
  const ctx = path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md');
  const project = path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md');

  const agentDir = runWrapper(env, ['pi', '--agent-dir', custom, '--print', 'hi'], bin);
  expect(agentDir.stdout).toBe(`${[
    '--append-system-prompt', ctx,
    '--append-system-prompt', project,
    '--append-system-prompt', `${custom}/APPEND_SYSTEM.md`,
    '--agent-dir', custom, '--print hi',
  ].join(' ')}\n`);

  const lastWins = runWrapper(env, ['pi', '--no-approve', '--approve'], bin);
  expect(lastWins.stdout).toBe(`${[
    '--append-system-prompt', ctx,
    '--append-system-prompt', project,
    '--no-approve', '--approve',
  ].join(' ')}\n`);

  const messageOnly = runWrapper(env, ['pi', '--print', 'use --no-approve carefully'], bin);
  expect(messageOnly.stdout).toBe(`${[
    '--append-system-prompt', ctx,
    '--append-system-prompt', project,
    '--print', 'use --no-approve carefully',
  ].join(' ')}\n`);

  const management = runWrapper(env, ['pi', 'auth', 'status'], bin);
  expect(management.stdout).toBe('auth status\n');
  expect(management.stderr).toContain('runs without the development context');
});

test('the Pi scan keeps --print list a session and lists after --agent-dir management', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, home } = fixture();
  const ctx = path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md');

  const session = runWrapper(env, ['pi', '--print', 'list'], bin);
  expect(session.stdout).toBe(`--append-system-prompt ${ctx} --print list\n`);

  const afterModel = runWrapper(env, ['pi', '--model', 'auth', 'status'], bin);
  expect(afterModel.stdout).toBe(`--append-system-prompt ${ctx} --model auth status\n`);

  const management = runWrapper(env, ['pi', '--agent-dir', path.join(home, 'x'), 'auth', 'status'], bin);
  expect(management.stdout).toBe(`--agent-dir ${path.join(home, 'x')} auth status\n`);
  expect(management.stderr).toContain('runs without the development context');
});

test('the Pi scan matches dispatch for flag-prefixed commands and -- boundaries', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, home, moduleDir } = fixture();
  fs.mkdirSync(path.join(moduleDir, '.pi'));
  fs.writeFileSync(path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'), '# project addendum\n');
  const custom = path.join(home, 'custom');
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, 'APPEND_SYSTEM.md'), '# custom\n');
  const ctx = path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md');
  const project = path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md');

  const verbose = runWrapper(env, ['pi', '--verbose', 'auth'], bin);
  expect(verbose.stdout).toBe(`--append-system-prompt ${ctx} --append-system-prompt ${project} --verbose auth\n`);

  const afterDash = runWrapper(env, ['pi', '--', 'auth'], bin);
  expect(afterDash.stdout).toBe(`--append-system-prompt ${ctx} --append-system-prompt ${project} -- auth\n`);

  const lateNoApprove = runWrapper(env, ['pi', 'hello', '--no-approve'], bin);
  expect(lateNoApprove.stdout).toBe(`--append-system-prompt ${ctx} hello --no-approve\n`);

  const lateAgentDir = runWrapper(env, ['pi', 'hello', '--agent-dir', custom], bin);
  expect(lateAgentDir.stdout).toBe(`${[
    '--append-system-prompt', ctx,
    '--append-system-prompt', project,
    '--append-system-prompt', `${custom}/APPEND_SYSTEM.md`,
    'hello --agent-dir', custom,
  ].join(' ')}\n`); // eslint-disable-line prefer-template

  const printAt = runWrapper(env, ['pi', '--print', '@file', 'auth'], bin);
  expect(printAt.stdout).toBe(`--append-system-prompt ${ctx} --append-system-prompt ${project} --print @file auth\n`);
});

test('Pi value options swallow a following trust flag, as in args.js', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, moduleDir } = fixture();
  fs.mkdirSync(path.join(moduleDir, '.pi'));
  fs.writeFileSync(path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'), '# project addendum\n');
  const ctx = path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md');
  const project = path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md');

  // -xt and --thinking consume the next token unconditionally, so pi would
  // never see --no-approve here; the project append must stay.
  ['-xt', '--thinking'].forEach((opt) => {
    const result = runWrapper(env, ['pi', opt, '--no-approve', 'hello'], bin);
    expect(result.stdout).toBe(`${[
      '--append-system-prompt', ctx,
      '--append-system-prompt', project,
      opt, '--no-approve', 'hello',
    ].join(' ')}\n`);
  });

  // --print consumes nothing here ("-na" starts with "-"), so trust applies.
  const print = runWrapper(env, ['pi', '--print', '-na', 'hello'], bin);
  expect(print.stdout).toBe(`--append-system-prompt ${ctx} --print -na hello\n`);
});

test('the wrapper expands ~ in PI_CODING_AGENT_DIR', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, home } = fixture();
  fs.mkdirSync(path.join(home, 'agent-custom'), { recursive: true });
  fs.writeFileSync(path.join(home, 'agent-custom', 'APPEND_SYSTEM.md'), '# tilde global\n');

  const result = runWrapper({ ...env, PI_CODING_AGENT_DIR: '~/agent-custom' }, ['pi'], bin);

  expect(result.stdout).toBe(`${[
    '--append-system-prompt', path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md'),
    '--append-system-prompt', `${path.join(home, 'agent-custom')}/APPEND_SYSTEM.md`,
  ].join(' ')}\n`);
});

test('a JSONC OPENCODE_CONFIG with comments and trailing commas is merged', () => {
  const { directory, tmpdir, env } = fixture();
  const jsonc = path.join(directory, 'config.jsonc');
  fs.writeFileSync(jsonc, [
    '{',
    '  // provider notes',
    '  "model": "x/y", /* block */',
    '  "instructions": ["~/user.md"],',
    '}',
  ].join('\n'));

  const { value } = installAgentContext('opencode', { ...env, OPENCODE_CONFIG: jsonc });

  const config = JSON.parse(fs.readFileSync(value, 'utf8'));
  expect(config.model).toBe('x/y');
  expect(config.instructions).toEqual([
    '~/user.md',
    path.join(tmpdir, 'ssdev', 'agent-context', 'opencode', 'ssdev-development.md'),
  ]);
});

test('relative {file:...} references are rebased into the copy', () => {
  const { directory, tmpdir, env } = fixture();
  const config = path.join(directory, 'config.json');
  fs.writeFileSync(config, JSON.stringify({
    agents: { build: { system: '{file:./system.md}' }, other: { system: '{file:/abs/x.md}' } },
    nested: ['{file:~/home.md}'],
  }));

  const { value } = installAgentContext('opencode', { ...env, OPENCODE_CONFIG: config });

  const merged = JSON.parse(fs.readFileSync(value, 'utf8'));
  expect(merged.agents.build.system).toBe(`{file:${path.join(directory, 'system.md')}}`);
  expect(merged.agents.other.system).toBe('{file:/abs/x.md}');
  expect(merged.nested[0]).toBe(`{file:${path.join(env.HOME, 'home.md')}}`);
  expect(merged.instructions[0]).toContain(path.join(tmpdir, 'ssdev', 'agent-context', 'opencode'));
});

test('a bind-mounted TMPDIR alias of a mounted directory is rejected', () => {
  const { env, appDir } = fixture();
  const {
    statSync, lstatSync, realpathSync,
  } = fs;
  const appStats = statSync(appDir);
  const aliasStats = { dev: appStats.dev, ino: appStats.ino, isSymbolicLink: () => false };
  const spies = [
    jest.spyOn(fs, 'statSync').mockImplementation((t, ...r) => (t === '/alias' ? aliasStats : statSync(t, ...r))),
    jest.spyOn(fs, 'lstatSync').mockImplementation((t, ...r) => (t === '/alias' ? aliasStats : lstatSync(t, ...r))),
    jest.spyOn(fs, 'realpathSync').mockImplementation((t) => (t === '/alias' ? '/alias' : realpathSync(t))),
  ];
  try {
    expect(() => installAgentContext('pi', { ...env, TMPDIR: '/alias' }))
      .toThrow(/bind mount/);
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});

test('mountinfo mounts of a mounted subtree on the same device are aliases', () => {
  const line = (id, dev, root, point) => `${id} ${id + 1} ${dev} ${root} ${point} rw,relatime - ext4 /dev/sda1 rw`;
  const text = [
    line(35, '0:30', '/', '/'),
    line(36, '8:1', '/host/checkout', '/checkout'),
    line(37, '8:1', '/host/checkout/sub', '/tmp/alias'),
    line(38, '8:1', '/host/checkout', '/var/www'),
    line(39, '8:1', '/host/elsewhere', '/opt/other'),
    line(40, '8:2', '/host/checkout/sub', '/tmp/different-device'),
  ].join('\n');

  expect(parseMountInfo(text, ['/checkout', '/app'])).toStrictEqual(['/tmp/alias', '/var/www']);
});

test('a bind mount of a checkout subtree aliasing the temp dir is rejected', () => {
  const { env, tmpdir, moduleDir } = fixture();
  const { readFileSync } = fs;
  const info = [
    `36 35 0:42 /host/sub ${moduleDir} rw,relatime - ext4 /dev/sda1 rw`,
    `37 35 0:42 /host/sub/deep ${tmpdir} rw,relatime - ext4 /dev/sda1 rw`,
  ].join('\n');
  const spy = jest.spyOn(fs, 'readFileSync')
    .mockImplementation((t, ...r) => (t === '/proc/self/mountinfo' ? info : readFileSync(t, ...r)));
  try {
    expect(() => installAgentContext('pi', { ...env, TMPDIR: tmpdir }))
      .toThrow(/mounted ssdev directories/);
  } finally {
    spy.mockRestore();
  }
});

test('a relative TMPDIR is rejected and TMPDIR falls back to the system temp dir', () => {
  expect(() => installAgentContext('pi', { ...fixture().env, TMPDIR: 'relative/tmp' }))
    .toThrow(/absolute path/);
  const { env } = fixture();
  delete env.TMPDIR;
  let result;
  try {
    result = installAgentContext('pi', env);
  } catch (error) {
    if (error.code === 'EACCES') return; // shared runner owns the temp namespace
    throw error;
  }
  try {
    expect(result.value)
      .toBe(path.posix.join(fs.realpathSync(os.tmpdir().replace(/\/$/, '')), 'ssdev', 'agent-context', 'pi', 'system.md'));
  } finally {
    fs.rmSync(result.value, { force: true });
  }
});

test('TMPDIR overrides pointing into the mounted directories are rejected', () => {
  const { env, appDir, moduleDir } = fixture();

  expect(() => installAgentContext('pi', { ...env, TMPDIR: appDir })).toThrow(/mounted ssdev directories/);
  expect(() => installAgentContext('pi', { ...env, TMPDIR: `${appDir}/../app` })).toThrow(/mounted ssdev directories/);
  expect(() => installAgentContext('copilot', { ...env, TMPDIR: path.join(moduleDir, 'tmp') }))
    .toThrow(/mounted ssdev directories/);
});

test('a context path through a symbolic link is rejected', () => {
  const { tmpdir, appDir, env } = fixture();
  fs.symlinkSync(appDir, path.join(tmpdir, 'link'));

  expect(() => installAgentContext('pi', { ...env, TMPDIR: path.join(tmpdir, 'link', 'x') }))
    .toThrow(/symbolic link/);
});

test('a symlinked ssdev root outside the mounts is refused and the user file survives', () => {
  const { tmpdir, home, env } = fixture();
  const userFile = path.join(home, '.config', 'agent-context', 'pi', 'system.md');
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, 'user content\n');
  fs.mkdirSync(path.join(tmpdir, 't'));
  fs.symlinkSync(path.join(home, '.config'), path.join(tmpdir, 't', 'ssdev'));

  expect(() => installAgentContext('pi', { ...env, TMPDIR: path.join(tmpdir, 't') }))
    .toThrow(/symbolic link/);
  expect(fs.readFileSync(userFile, 'utf8')).toBe('user content\n');
});

test('the wrapper injects the Pi append flags and all user arguments', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env, moduleDir } = fixture();
  fs.mkdirSync(path.join(moduleDir, '.pi'));
  fs.writeFileSync(path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'), '# project addendum\n');

  const result = runWrapper(env, ['pi', '--print', 'explain'], bin);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`${[
    '--append-system-prompt',
    path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md'),
    '--append-system-prompt',
    path.join(moduleDir, '.pi', 'APPEND_SYSTEM.md'),
    '--print explain',
  ].join(' ')}\n`);
});

test('the wrapper injects only the ssdev context when the project has no APPEND_SYSTEM.md', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env } = fixture();

  const result = runWrapper(env, ['pi'], bin);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`--append-system-prompt ${path.join(env.TMPDIR, 'ssdev', 'agent-context', 'pi', 'system.md')}\n`);
});

test('the wrapper leaves Pi management subcommands untouched', () => {
  const bin = stubBin();
  makeStub(bin, 'pi', '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*"\n');
  const { env } = fixture();

  const result = runWrapper(env, ['pi', 'auth', 'status'], bin);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe('auth status\n');
  expect(result.stderr).toContain('runs without the development context');
});

test('the wrapper exports the merged Copilot dirs including whitespace paths', () => {
  const bin = stubBin();
  makeStub(bin, 'copilot', [
    '#!/usr/bin/env bash',
    'printf \'%s\\n\' "${COPILOT_CUSTOM_INSTRUCTIONS_DIRS:-unset}"', // eslint-disable-line no-template-curly-in-string
    'printf \'%s\\n\' "$*"',
  ].join('\n'));
  const { tmpdir, env } = fixture({ COPILOT_CUSTOM_INSTRUCTIONS_DIRS: '/custom/a' });
  const spacedTmpdir = path.join(tmpdir, 'with space');

  const result = runWrapper({ ...env, TMPDIR: spacedTmpdir }, ['copilot', '--prompt', 'implement the feature'], bin);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`${path.join(spacedTmpdir, 'ssdev', 'agent-context', 'copilot')},/custom/a\n--prompt implement the feature\n`);
});

test('the wrapper exports the OpenCode config', () => {
  const bin = stubBin();
  makeStub(bin, 'opencode', [
    '#!/usr/bin/env bash',
    'printf \'%s\\n\' "${OPENCODE_CONFIG:-unset}"', // eslint-disable-line no-template-curly-in-string
    'printf \'%s\\n\' "$*"',
  ].join('\n'));
  const { env } = fixture();

  const result = runWrapper(env, ['opencode', 'run', 'explain'], bin);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`${path.join(env.TMPDIR, 'ssdev', 'agent-context', 'opencode', 'opencode.json')}\nrun explain\n`);
  expect(JSON.parse(fs.readFileSync(result.stdout.split('\n')[0], 'utf8')).instructions).toHaveLength(1);
});

test.each(['pi', 'copilot', 'opencode'])('the wrapper aborts %s without starting the agent when generation fails', (name) => {
  const bin = stubBin();
  const marker = path.join(bin, 'started');
  makeStub(bin, name, `#!/usr/bin/env bash\nprintf x > '${marker}'\n`);
  const { env } = fixture();
  ['SSDEV_MODE', 'SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR', 'SSDEV_VENDOR_DIR', 'SSDEV_BIN_DIR', 'SSDEV_APP_URL']
    .forEach((variable) => delete env[variable]);

  const result = runWrapper(env, [name, '--version'], bin);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`aborting ${name}`);
  expect(fs.existsSync(marker)).toBe(false);
});
