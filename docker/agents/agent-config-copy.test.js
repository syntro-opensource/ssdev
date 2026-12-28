/* eslint-env jest */
/* eslint-disable no-bitwise, no-restricted-syntax */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  spawnSync: jest.fn(),
}));

const { execFileSync, spawnSync } = require('child_process');
const { copyUserConfig, NATIVE_DIRECTORIES } = require('./agent-config-copy');

const temporaryDirectories = [];

beforeEach(() => {
  spawnSync.mockReturnValue({ status: 32 });
});

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-copy-'));
  temporaryDirectories.push(directory);
  const source = path.join(directory, 'source');
  const home = path.join(directory, 'home');
  const project = path.join(directory, 'project');
  fs.mkdirSync(source);
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  return {
    directory,
    source,
    home,
    project,
    options: {
      cwd: project,
      env: { SSDEV_PROJECT_DIR: project, SSDEV_APP_DIR: path.join(project, 'app') },
    },
  };
}

afterEach(() => {
  spawnSync.mockReset();
  jest.restoreAllMocks();
  while (temporaryDirectories.length) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test.each(Object.keys(NATIVE_DIRECTORIES))(
  'copies the complete %s tree into its native directory',
  (agent) => {
    const f = fixture();
    fs.mkdirSync(path.join(f.source, 'nested'));
    fs.mkdirSync(path.join(f.source, 'empty'));
    fs.writeFileSync(path.join(f.source, 'nested', 'target.txt'), 'original\n');
    fs.writeFileSync(path.join(f.source, '.dotfile'), 'dotfile\n');
    fs.writeFileSync(path.join(f.source, 'script'), '#!/bin/sh\n');
    fs.chmodSync(path.join(f.source, 'script'), 0o751);
    fs.writeFileSync(path.join(f.directory, 'outside'), 'outside\n');
    fs.symlinkSync('nested/target.txt', path.join(f.source, 'link'));
    fs.symlinkSync('link', path.join(f.source, 'chain'));
    fs.symlinkSync('../outside', path.join(f.source, 'external'));
    fs.symlinkSync('/etc/passwd', path.join(f.source, 'absolute'));
    fs.symlinkSync('external', path.join(f.source, 'external-chain'));
    fs.mkdirSync(path.join(f.source, 'other'));
    fs.symlinkSync('target.txt', path.join(f.source, 'nested', 'internal-link'));
    fs.symlinkSync('../nested/target.txt', path.join(f.source, 'other', 'alias'));
    fs.symlinkSync('alias', path.join(f.source, 'other', 'chain'));
    fs.symlinkSync('../nested/internal-link', path.join(f.source, 'other', 'nested-chain'));
    const warning = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const destination = copyUserConfig(agent, f.source, f.home, f.options);

    expect(destination).toBe(path.join(fs.realpathSync(f.home), NATIVE_DIRECTORIES[agent]));
    expect(fs.readFileSync(path.join(destination, 'nested', 'target.txt'), 'utf8')).toBe('original\n');
    expect(fs.readFileSync(path.join(destination, '.dotfile'), 'utf8')).toBe('dotfile\n');
    expect(fs.statSync(path.join(destination, 'empty')).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(destination, 'script')).mode & 0o111).not.toBe(0);
    expect(fs.statSync(path.join(destination, 'script')).mode & 0o200).not.toBe(0);
    expect(fs.readlinkSync(path.join(destination, 'link'))).toBe('nested/target.txt');
    expect(fs.readlinkSync(path.join(destination, 'chain'))).toBe('link');
    expect(fs.readlinkSync(path.join(destination, 'other', 'alias'))).toBe('../nested/target.txt');
    expect(fs.readlinkSync(path.join(destination, 'other', 'chain'))).toBe('alias');
    expect(fs.readFileSync(path.join(destination, 'other', 'nested-chain'), 'utf8')).toBe('original\n');
    for (const name of ['external', 'absolute', 'external-chain']) {
      expect(fs.existsSync(path.join(destination, name))).toBe(false);
    }
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipping unsupported symlink'));
    fs.writeFileSync(path.join(destination, 'nested', 'target.txt'), 'runtime edit\n');
    expect(fs.readFileSync(path.join(f.source, 'nested', 'target.txt'), 'utf8')).toBe('original\n');
  },
);

test('skips a relative link with a missing intermediate before a parent component', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.source, 'common'));
  fs.writeFileSync(path.join(f.source, 'common', 'instructions.md'), 'instructions');
  fs.symlinkSync('missing/../common/instructions.md', path.join(f.source, 'bad'));
  const warning = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

  const destination = copyUserConfig('pi', f.source, f.home, f.options);

  expect(fs.existsSync(path.join(destination, 'bad'))).toBe(false);
  expect(fs.readFileSync(path.join(destination, 'common', 'instructions.md'), 'utf8')).toBe('instructions');
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('missing path component'));
});

test('skips a relative link with a regular file before a parent component', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.source, 'file'), 'regular file');
  fs.writeFileSync(path.join(f.source, 'target'), 'target');
  fs.symlinkSync('file/../target', path.join(f.source, 'bad'));
  const warning = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

  const destination = copyUserConfig('pi', f.source, f.home, f.options);

  expect(fs.existsSync(path.join(destination, 'bad'))).toBe(false);
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('non-directory path component'));
});

test('makes read-only copied directories writable before removing unsupported links', () => {
  const f = fixture();
  const readOnly = path.join(f.source, 'read-only');
  fs.mkdirSync(readOnly);
  fs.writeFileSync(path.join(readOnly, 'target'), 'target');
  fs.writeFileSync(path.join(f.directory, 'outside'), 'outside');
  fs.symlinkSync('../outside', path.join(readOnly, 'bad'));
  fs.chmodSync(path.join(readOnly, 'target'), 0o444);
  fs.chmodSync(readOnly, 0o555);
  const warning = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

  try {
    const destination = copyUserConfig('pi', f.source, f.home, f.options);
    const copied = path.join(destination, 'read-only');

    expect(fs.existsSync(path.join(copied, 'bad'))).toBe(false);
    expect(fs.statSync(copied).mode & 0o200).not.toBe(0);
    expect(fs.statSync(path.join(copied, 'target')).mode & 0o200).not.toBe(0);
    expect(fs.statSync(readOnly).mode & 0o777).toBe(0o555);
    expect(fs.lstatSync(path.join(readOnly, 'bad')).isSymbolicLink()).toBe(true);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipping unsupported symlink'));
  } finally {
    fs.chmodSync(readOnly, 0o755);
  }
});

test('warns and skips special files without changing the source', () => {
  const f = fixture();
  const fifo = path.join(f.source, 'fifo');
  execFileSync('mkfifo', [fifo]);
  const warning = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

  const destination = copyUserConfig('pi', f.source, f.home, f.options);

  expect(fs.existsSync(path.join(destination, 'fifo'))).toBe(false);
  expect(fs.lstatSync(fifo).isFIFO()).toBe(true);
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('unsupported file'));
});

test('accepts an empty selected directory', () => {
  const f = fixture();
  const destination = copyUserConfig('pi', f.source, f.home, f.options);
  expect(fs.readdirSync(destination)).toEqual([]);
});

test('replaces an older runtime copy without changing the source', () => {
  const f = fixture();
  const destination = path.join(fs.realpathSync(f.home), NATIVE_DIRECTORIES.pi);
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, 'old'), 'old');
  fs.writeFileSync(path.join(f.source, 'new'), 'new');

  copyUserConfig('pi', f.source, f.home, f.options);

  expect(fs.existsSync(path.join(destination, 'old'))).toBe(false);
  expect(fs.readFileSync(path.join(destination, 'new'), 'utf8')).toBe('new');
  expect(fs.existsSync(path.join(f.source, 'old'))).toBe(false);
});

test('keeps session copies isolated and refreshes host changes', () => {
  const f = fixture();
  const otherHome = path.join(f.directory, 'other-home');
  fs.mkdirSync(otherHome);
  const sourceFile = path.join(f.source, 'settings.json');
  fs.writeFileSync(sourceFile, 'host one');
  const first = copyUserConfig('pi', f.source, f.home, f.options);
  const second = copyUserConfig('pi', f.source, otherHome, f.options);
  fs.writeFileSync(path.join(first, 'settings.json'), 'runtime edit');
  expect(fs.readFileSync(path.join(second, 'settings.json'), 'utf8')).toBe('host one');
  fs.writeFileSync(sourceFile, 'host two');

  const firstNext = copyUserConfig('pi', f.source, f.home, f.options);
  const secondNext = copyUserConfig('pi', f.source, otherHome, f.options);

  expect(fs.readFileSync(path.join(firstNext, 'settings.json'), 'utf8')).toBe('host two');
  expect(fs.readFileSync(path.join(secondNext, 'settings.json'), 'utf8')).toBe('host two');
  expect(fs.readFileSync(sourceFile, 'utf8')).toBe('host two');
});

test('refuses a symlinked native parent instead of writing through it', () => {
  const f = fixture();
  fs.symlinkSync(f.project, path.join(f.home, '.pi'));

  expect(() => copyUserConfig('pi', f.source, f.home, f.options)).toThrow('symlink');
  expect(fs.existsSync(path.join(f.project, '.pi'))).toBe(false);
});

test('refuses a native destination inside the project checkout', () => {
  const f = fixture();

  expect(() => copyUserConfig('pi', f.source, f.project, f.options)).toThrow('inside or above');
  expect(fs.existsSync(path.join(f.project, '.pi'))).toBe(false);
});

test.each([
  ['pi', 'PI_CODING_AGENT_DIR'],
  ['copilot', 'COPILOT_HOME'],
  ['opencode', 'OPENCODE_CONFIG_DIR'],
])('ignores the %s native destination override', (agent, variable) => {
  const f = fixture();
  const redirected = path.join(f.project, `${agent}-redirected`);
  fs.writeFileSync(path.join(f.source, 'marker'), agent);
  const env = { ...f.options.env, [variable]: redirected };

  const result = copyUserConfig(agent, f.source, f.home, { ...f.options, env });
  const standard = path.join(fs.realpathSync(f.home), NATIVE_DIRECTORIES[agent]);

  expect(result).toBe(standard);
  expect(fs.readFileSync(path.join(standard, 'marker'), 'utf8')).toBe(agent);
  expect(fs.existsSync(redirected)).toBe(false);
  expect(env[variable]).toBe(redirected);
});

test('ignores XDG_CONFIG_HOME without changing it', () => {
  const f = fixture();
  const xdg = path.join(f.project, 'xdg');
  fs.writeFileSync(path.join(f.source, 'marker'), 'opencode');
  const env = { ...f.options.env, XDG_CONFIG_HOME: xdg };

  const result = copyUserConfig('opencode', f.source, f.home, { ...f.options, env });
  const standard = path.join(fs.realpathSync(f.home), NATIVE_DIRECTORIES.opencode);

  expect(result).toBe(standard);
  expect(fs.readFileSync(path.join(standard, 'marker'), 'utf8')).toBe('opencode');
  expect(fs.existsSync(xdg)).toBe(false);
  expect(env.XDG_CONFIG_HOME).toBe(xdg);
});
