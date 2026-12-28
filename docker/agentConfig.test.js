/* eslint-env jest */
/* eslint-disable no-bitwise */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepareAgentConfig, resolveAgentConfig } = require('./agentConfig');

const temporaryDirectories = [];

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-config-'));
  temporaryDirectories.push(directory);
  const home = path.join(directory, 'home');
  fs.mkdirSync(home);
  return { directory, home };
}

afterEach(() => {
  while (temporaryDirectories.length) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test('creates the default private source directory without creating config.json', () => {
  const { home } = fixture();
  const resolved = prepareAgentConfig('pi', { env: {}, home });

  const homeRoot = fs.realpathSync(home);
  expect(resolved.root).toBe(path.join(homeRoot, '.ssdev'));
  expect(resolved.source).toBe(path.join(homeRoot, '.ssdev', 'agents', 'pi'));
  expect(fs.statSync(resolved.root).mode & 0o777).toBe(0o700);
  expect(fs.statSync(resolved.source).mode & 0o777).toBe(0o700);
  expect(fs.existsSync(path.join(resolved.root, 'config.json'))).toBe(false);
});

test('resolves a relative environment override against the host home', () => {
  const { home } = fixture();
  const resolved = resolveAgentConfig('opencode', { env: { SSDEV_CONFIG_DIR: 'custom-config' }, home });

  const homeRoot = fs.realpathSync(home);
  expect(resolved.root).toBe(path.join(homeRoot, 'custom-config'));
  expect(resolved.source).toBe(path.join(homeRoot, 'custom-config', 'agents', 'opencode'));
});

test('resolves relative and absolute per-agent configDir values', () => {
  const { directory, home } = fixture();
  const root = path.join(home, 'config');
  const absolute = path.join(directory, 'outside');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({
    agents: {
      pi: { configDir: 'native/pi' },
      copilot: { configDir: absolute },
    },
  }));

  expect(prepareAgentConfig('pi', { env: { SSDEV_CONFIG_DIR: root }, home }).source)
    .toBe(path.join(fs.realpathSync(root), 'native', 'pi'));
  expect(prepareAgentConfig('copilot', { env: { SSDEV_CONFIG_DIR: root }, home }).source)
    .toBe(path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute)));
});

test('preserves an existing config file while preparing missing directories', () => {
  const { home } = fixture();
  const root = path.join(home, '.ssdev');
  fs.mkdirSync(root);
  const configFile = path.join(root, 'config.json');
  const contents = '{"agents":{"pi":{"configDir":"agents/pi"}}}\n';
  fs.writeFileSync(configFile, contents);

  prepareAgentConfig('pi', { env: {}, home });

  expect(fs.readFileSync(configFile, 'utf8')).toBe(contents);
});

test('reports malformed JSON before creating a selected source', () => {
  const { home } = fixture();
  const root = path.join(home, '.ssdev');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'config.json'), '{broken');

  expect(() => prepareAgentConfig('pi', { env: {}, home })).toThrow('malformed JSON');
  expect(fs.existsSync(path.join(root, 'agents'))).toBe(false);
});

test('rejects invalid configDir values and non-directory sources', () => {
  const { home } = fixture();
  const root = path.join(home, '.ssdev');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ agents: { pi: { configDir: 42 } } }));
  expect(() => prepareAgentConfig('pi', { env: {}, home })).toThrow('configDir');

  fs.writeFileSync(path.join(root, 'config.json'), '{}');
  fs.mkdirSync(path.join(root, 'agents'));
  fs.writeFileSync(path.join(root, 'agents', 'pi'), 'not a directory');
  expect(() => prepareAgentConfig('pi', { env: {}, home })).toThrow('not a directory');
});

test('rejects unknown agents and empty environment overrides', () => {
  const { home } = fixture();
  expect(() => resolveAgentConfig('unknown', { env: {}, home })).toThrow('unknown coding agent');
  expect(() => resolveAgentConfig('pi', { env: { SSDEV_CONFIG_DIR: '' }, home })).toThrow('SSDEV_CONFIG_DIR');
});

test('rejects a missing source below a symlink into the checkout', () => {
  const { directory, home } = fixture();
  const project = path.join(directory, 'project');
  fs.mkdirSync(project);
  fs.symlinkSync(project, path.join(home, 'link'));
  const root = path.join(home, '.ssdev');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({
    agents: { pi: { configDir: path.join(home, 'link', 'new-config') } },
  }));

  expect(() => prepareAgentConfig('pi', { env: {}, home, cwd: project })).toThrow('development checkout');
  expect(fs.existsSync(path.join(project, 'new-config'))).toBe(false);
});

test('rejects a configuration root inside the checkout', () => {
  const { directory, home } = fixture();
  const project = path.join(directory, 'project');
  const root = path.join(project, 'config');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'config.json'), '{}');

  expect(() => prepareAgentConfig('pi', { env: { SSDEV_CONFIG_DIR: root }, home, cwd: project }))
    .toThrow('development checkout');
});

test('rejects sources that expose the home directory or Docker socket', () => {
  const { home } = fixture();
  const root = path.join(home, '.ssdev');
  fs.mkdirSync(root);
  ['/', home, '/var/run', '/run'].forEach((source) => {
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ agents: { pi: { configDir: source } } }));
    expect(() => resolveAgentConfig('pi', { env: {}, home })).toThrow('refusing to mount');
  });
});
