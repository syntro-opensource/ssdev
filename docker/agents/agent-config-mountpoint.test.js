/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('child_process', () => ({ spawnSync: jest.fn() }));

const { spawnSync } = require('child_process');
const { copyUserConfig, NATIVE_DIRECTORIES } = require('./agent-config-copy');

const temporaryDirectories = [];

afterEach(() => {
  spawnSync.mockReset();
  while (temporaryDirectories.length) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test('refuses a persistent native mount point without deleting it', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-mountpoint-'));
  temporaryDirectories.push(directory);
  const source = path.join(directory, 'source');
  const home = path.join(directory, 'home');
  const project = path.join(directory, 'project');
  fs.mkdirSync(source);
  fs.mkdirSync(home);
  fs.mkdirSync(project);
  const destination = path.join(fs.realpathSync(home), NATIVE_DIRECTORIES.pi);
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, 'keep'), 'persistent');
  fs.writeFileSync(path.join(source, 'marker'), 'new');
  spawnSync.mockReturnValue({ status: 0 });

  expect(() => copyUserConfig('pi', source, home, {
    cwd: project,
    env: { SSDEV_PROJECT_DIR: project },
  })).toThrow('persistent mount point');
  expect(fs.readFileSync(path.join(destination, 'keep'), 'utf8')).toBe('persistent');
  expect(spawnSync).toHaveBeenCalledWith('/usr/bin/mountpoint', ['-q', destination], { stdio: 'ignore' });

  spawnSync.mockReturnValue({ status: 32 });
  expect(() => copyUserConfig('pi', source, home, {
    cwd: project,
    env: { SSDEV_PROJECT_DIR: project },
  })).not.toThrow();
  expect(fs.existsSync(path.join(destination, 'keep'))).toBe(false);
  expect(fs.readFileSync(path.join(destination, 'marker'), 'utf8')).toBe('new');
});
