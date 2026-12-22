/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const command = path.join(__dirname, 'ssdev-update-module-deps.js');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-container-deps-'));
  const moduleRoot = path.join(directory, 'module');
  const instanceRoot = path.join(directory, 'instance');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(moduleRoot, { recursive: true });
  fs.mkdirSync(bin);
  ['.ssdev-initialized', '.ssdev-base-composer.json', 'composer.json', 'vendor/autoload.php']
    .forEach((file) => {
      const target = path.join(instanceRoot, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file === 'composer.json' || file === '.ssdev-base-composer.json' ? '{}' : '');
    });
  fs.writeFileSync(path.join(moduleRoot, 'composer.json'), JSON.stringify({ name: 'syntro/test-module' }));
  fs.writeFileSync(path.join(moduleRoot, 'package.json'), JSON.stringify({
    ssdev: {
      recipe: 'silverstripe/installer:^6',
      'module-deps': { 'phpunit/phpunit': '^11' },
      'module-app': 'development/app',
    },
  }));
  const payloadFile = path.join(directory, 'php.json');
  fs.writeFileSync(path.join(bin, 'php'), [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    'fs.writeFileSync(process.env.PHP_ARGS, JSON.stringify({ args: process.argv.slice(2), composerHome: process.env.COMPOSER_HOME }));',
  ].join('\n'), { mode: 0o755 });
  return {
    directory,
    moduleRoot,
    instanceRoot,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      PHP_ARGS: payloadFile,
      SSDEV_MODULE_MODE: '1',
      HOME: '/home/agent',
      SSDEV_MODULE_ROOT: moduleRoot,
      SSDEV_INSTANCE_ROOT: instanceRoot,
    },
    payload: () => JSON.parse(fs.readFileSync(payloadFile, 'utf8')),
  };
}

function run(env) {
  return spawnSync(process.execPath, [command], { encoding: 'utf8', env });
}

test('updates the mounted Silverstripe instance with the module configuration', () => {
  const fixtureData = fixture();
  try {
    const result = run(fixtureData.env);
    expect(result.status).toBe(0);
    const invocation = fixtureData.payload();
    const payload = JSON.parse(Buffer.from(invocation.args[1], 'base64').toString('utf8'));
    expect(invocation.args[0]).toBe('/opt/ssdev/moduleProvisioning.php');
    expect(invocation.composerHome).toBe('/home/agent/.composer');
    expect(payload).toEqual({
      action: 'update',
      root: fixtureData.instanceRoot,
      moduleManifest: path.join(fixtureData.moduleRoot, 'composer.json'),
      recipe: 'silverstripe/installer:^6',
      moduleDeps: { 'phpunit/phpunit': '^11' },
      moduleApp: 'development/app',
      requireInitialized: true,
      agent: true,
    });
  } finally {
    fs.rmSync(fixtureData.directory, { recursive: true, force: true });
  }
});

test('re-reads package.json for every dependency update', () => {
  const fixtureData = fixture();
  try {
    expect(run(fixtureData.env).status).toBe(0);
    fs.writeFileSync(path.join(fixtureData.moduleRoot, 'package.json'), JSON.stringify({
      ssdev: {
        recipe: 'example/changed-recipe:^2',
        'module-deps': { 'example/changed': '^3' },
      },
    }));
    expect(run(fixtureData.env).status).toBe(0);
    const invocation = fixtureData.payload();
    const payload = JSON.parse(Buffer.from(invocation.args[1], 'base64').toString('utf8'));
    expect(payload.recipe).toBe('example/changed-recipe:^2');
    expect(payload.moduleDeps).toEqual({ 'example/changed': '^3' });
    expect(payload.moduleApp).toBeUndefined();
  } finally {
    fs.rmSync(fixtureData.directory, { recursive: true, force: true });
  }
});

test('supports a module without package.json and preserves its managed app link', () => {
  const fixtureData = fixture();
  try {
    fs.rmSync(path.join(fixtureData.moduleRoot, 'package.json'));
    const result = run({
      ...fixtureData.env,
      SSDEV_MODULE_CONFIG: JSON.stringify({ recipe: 'example/fallback:^1', moduleDeps: {} }),
    });
    expect(result.status).toBe(0);
    const invocation = fixtureData.payload();
    const payload = JSON.parse(Buffer.from(invocation.args[1], 'base64').toString('utf8'));
    expect(payload.recipe).toBe('example/fallback:^1');
    expect(payload.moduleDeps).toEqual({});
    expect(payload.preserveModuleApp).toBe(true);
    expect(payload.moduleApp).toBeUndefined();
  } finally {
    fs.rmSync(fixtureData.directory, { recursive: true, force: true });
  }
});

test('keeps explicit CLI module overrides ahead of package.json', () => {
  const fixtureData = fixture();
  try {
    const result = run({
      ...fixtureData.env,
      SSDEV_MODULE_CLI_OVERRIDES: JSON.stringify({
        recipe: 'example/cli-recipe:^4',
        moduleDeps: { 'example/cli': '^5' },
      }),
    });
    expect(result.status).toBe(0);
    const invocation = fixtureData.payload();
    const payload = JSON.parse(Buffer.from(invocation.args[1], 'base64').toString('utf8'));
    expect(payload.recipe).toBe('example/cli-recipe:^4');
    expect(payload.moduleDeps).toEqual({ 'example/cli': '^5' });
    expect(payload.moduleApp).toBe('development/app');
  } finally {
    fs.rmSync(fixtureData.directory, { recursive: true, force: true });
  }
});

test('merges dotted CLI dependency overrides with fresh package settings', () => {
  const fixtureData = fixture();
  try {
    fs.writeFileSync(path.join(fixtureData.moduleRoot, 'package.json'), JSON.stringify({
      ssdev: {
        recipe: 'silverstripe/installer:^6',
        'module-deps': {
          'phpunit/phpunit': '^11',
          'example/fresh': '^6',
          'example/cli': '^1',
        },
      },
    }));
    const result = run({
      ...fixtureData.env,
      SSDEV_MODULE_CLI_OVERRIDES: JSON.stringify({
        moduleDepsDotted: { 'example/cli': '^5' },
      }),
    });
    expect(result.status).toBe(0);
    const invocation = fixtureData.payload();
    const payload = JSON.parse(Buffer.from(invocation.args[1], 'base64').toString('utf8'));
    expect(payload.moduleDeps).toEqual({
      'phpunit/phpunit': '^11',
      'example/fresh': '^6',
      'example/cli': '^5',
    });
  } finally {
    fs.rmSync(fixtureData.directory, { recursive: true, force: true });
  }
});

test('refuses to update outside a module-mode agent', () => {
  const result = run({ ...process.env, SSDEV_MODULE_MODE: '0' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('only for agents started by ssdev in module mode');
});

test('delegates the initialized-installation check to the locked provisioner', () => {
  const fixtureData = fixture();
  try {
    fs.rmSync(path.join(fixtureData.instanceRoot, '.ssdev-initialized'));
    const result = run(fixtureData.env);
    expect(result.status).toBe(0);
    const invocation = fixtureData.payload();
    const payload = JSON.parse(Buffer.from(invocation.args[1], 'base64').toString('utf8'));
    expect(payload.requireInitialized).toBe(true);
  } finally {
    fs.rmSync(fixtureData.directory, { recursive: true, force: true });
  }
});
