/* eslint-env jest */
/* eslint-disable no-bitwise, no-restricted-syntax */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { copyUserConfig, NATIVE_DIRECTORIES } = require('./agent-config-copy');

const temporaryDirectories = [];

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
    for (const name of ['external', 'absolute', 'external-chain']) {
      expect(fs.existsSync(path.join(destination, name))).toBe(false);
    }
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('skipping unsupported symlink'));
    fs.writeFileSync(path.join(destination, 'nested', 'target.txt'), 'runtime edit\n');
    expect(fs.readFileSync(path.join(f.source, 'nested', 'target.txt'), 'utf8')).toBe('original\n');
  },
);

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

test('refreshes the runtime copy from host files on repeated preparation', () => {
  const f = fixture();
  const sourceFile = path.join(f.source, 'settings.json');
  fs.writeFileSync(sourceFile, 'host one');
  const destination = copyUserConfig('pi', f.source, f.home, f.options);
  fs.writeFileSync(path.join(destination, 'settings.json'), 'runtime edit');
  fs.writeFileSync(sourceFile, 'host two');

  copyUserConfig('pi', f.source, f.home, f.options);

  expect(fs.readFileSync(path.join(destination, 'settings.json'), 'utf8')).toBe('host two');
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
])('honors an absolute %s native config override', (agent, variable) => {
  const f = fixture();
  const destination = path.join(f.directory, `${agent}-native`);
  fs.writeFileSync(path.join(f.source, 'marker'), agent);
  const env = { ...f.options.env, [variable]: destination };

  const result = copyUserConfig(agent, f.source, f.home, { ...f.options, env });

  expect(result).toBe(destination);
  expect(fs.readFileSync(path.join(destination, 'marker'), 'utf8')).toBe(agent);
});

test('honors XDG_CONFIG_HOME for OpenCode', () => {
  const f = fixture();
  const xdg = path.join(f.directory, 'xdg');
  fs.writeFileSync(path.join(f.source, 'marker'), 'opencode');

  const result = copyUserConfig('opencode', f.source, f.home, {
    ...f.options,
    env: { ...f.options.env, XDG_CONFIG_HOME: xdg },
  });

  expect(result).toBe(path.join(xdg, 'opencode'));
  expect(fs.readFileSync(path.join(result, 'marker'), 'utf8')).toBe('opencode');
});

test('rejects relative native overrides and attempts to replace HOME', () => {
  const f = fixture();
  expect(() => copyUserConfig('copilot', f.source, f.home, {
    ...f.options,
    env: { ...f.options.env, COPILOT_HOME: 'relative' },
  })).toThrow('absolute path');
  expect(() => copyUserConfig('pi', f.source, f.home, {
    ...f.options,
    env: { ...f.options.env, PI_CODING_AGENT_DIR: f.home },
  })).toThrow('replace HOME');
});
