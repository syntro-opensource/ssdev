/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('child_process', () => ({ spawnSync: jest.fn() }));

const { spawnSync } = require('child_process');
const { copyUserConfig, NATIVE_DIRECTORIES } = require('./agent-config-copy');

const temporaryDirectories = [];

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-mountpoint-'));
  temporaryDirectories.push(directory);
  const source = path.join(directory, 'source');
  const home = path.join(directory, 'home');
  const project = path.join(directory, 'project');
  fs.mkdirSync(source);
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  return {
    source,
    home,
    destination: path.join(fs.realpathSync(home), NATIVE_DIRECTORIES.pi),
    options: { cwd: project, env: { SSDEV_PROJECT_DIR: project } },
  };
}

function copy(f) {
  return () => copyUserConfig('pi', f.source, f.home, f.options);
}

afterEach(() => {
  spawnSync.mockReset();
  while (temporaryDirectories.length) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test('refuses a persistent native mount point without deleting it', () => {
  const f = fixture();
  fs.mkdirSync(f.destination, { recursive: true });
  fs.writeFileSync(path.join(f.destination, 'keep'), 'persistent');
  fs.writeFileSync(path.join(f.source, 'marker'), 'new');
  spawnSync.mockReturnValue({ status: 0 });

  expect(copy(f)).toThrow('persistent mount point');
  expect(fs.readFileSync(path.join(f.destination, 'keep'), 'utf8')).toBe('persistent');
  expect(spawnSync).toHaveBeenCalledWith('/usr/bin/mountpoint', ['-q', f.destination], { stdio: 'ignore' });

  spawnSync.mockReturnValue({ status: 32 });
  expect(copy(f)).not.toThrow();
  expect(fs.existsSync(path.join(f.destination, 'keep'))).toBe(false);
  expect(fs.readFileSync(path.join(f.destination, 'marker'), 'utf8')).toBe('new');
});

test('refuses a persistent parent mount without deleting existing files', () => {
  const f = fixture();
  const parent = path.dirname(f.destination);
  fs.mkdirSync(f.destination, { recursive: true });
  fs.writeFileSync(path.join(f.destination, 'keep'), 'persistent');
  fs.writeFileSync(path.join(parent, 'parent-keep'), 'persistent');
  fs.writeFileSync(path.join(f.source, 'marker'), 'new');
  spawnSync.mockImplementation((command, args) => ({
    status: args[1] === parent ? 0 : 32,
  }));

  expect(copy(f)).toThrow('persistent mount point');
  expect(fs.readFileSync(path.join(f.destination, 'keep'), 'utf8')).toBe('persistent');
  expect(fs.readFileSync(path.join(parent, 'parent-keep'), 'utf8')).toBe('persistent');
});

test('refuses a persistent nested mount without deleting existing files', () => {
  const f = fixture();
  const nested = path.join(f.destination, 'nested');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'keep'), 'persistent');
  fs.writeFileSync(path.join(f.destination, 'old'), 'old');
  fs.writeFileSync(path.join(f.source, 'marker'), 'new');
  spawnSync.mockImplementation((command, args) => ({
    status: args[1] === nested ? 0 : 32,
  }));

  expect(copy(f)).toThrow('persistent mount point');
  expect(fs.readFileSync(path.join(nested, 'keep'), 'utf8')).toBe('persistent');
  expect(fs.readFileSync(path.join(f.destination, 'old'), 'utf8')).toBe('old');
});

test.each([1, 2])('aborts safely when mount inspection returns %s', (status) => {
  const f = fixture();
  const nested = path.join(f.destination, 'nested');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'keep'), 'persistent');
  fs.writeFileSync(path.join(f.source, 'marker'), 'new');
  spawnSync.mockImplementation((command, args) => ({
    status: args[1] === nested ? status : 32,
  }));

  expect(copy(f)).toThrow('could not inspect mount point');
  expect(fs.readFileSync(path.join(nested, 'keep'), 'utf8')).toBe('persistent');
  expect(fs.existsSync(path.join(f.destination, 'marker'))).toBe(false);
});
