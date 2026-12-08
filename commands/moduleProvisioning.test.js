/* eslint-env jest */
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../docker/execComposeWithTTY', () => jest.fn());
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');

const phpAvailable = spawnSync('php', ['-v'], { stdio: 'ignore' }).status === 0;

describe('module provisioning helpers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('validates and preserves package names in module-deps dictionaries', () => {
    const dependencies = {
      'phpunit/phpunit': '^11',
      'dnadesign/silverstripe-elemental': '^6',
    };

    expect(provisionModule.validateModuleDeps(dependencies)).toBe(dependencies);
    expect(() => provisionModule.validateModuleDeps(['^11'])).toThrow(/must be an object/);
    expect(() => provisionModule.validateModuleDeps({ 'phpunit/phpunit': '' })).toThrow(/non-empty string/);
  });

  test('does not provision projects', async () => {
    await expect(provisionModule({ mode: 'project' }, {}, 'ensure')).resolves.toBeUndefined();
    expect(execComposeWithTTY).not.toHaveBeenCalled();
  });

  test('runs module provisioning with the configured recipe and dependencies', async () => {
    execComposeWithTTY.mockResolvedValue(0);
    const config = { config: ['compose.yml'] };
    const moduleDeps = { 'phpunit/phpunit': '^11' };

    await provisionModule({
      mode: 'module',
      recipe: 'silverstripe/installer:^6',
      'module-deps': moduleDeps,
    }, config, 'ensure');

    const [command, argumentsList, composeConfig] = execComposeWithTTY.mock.calls[0];
    expect(command).toBe('run');
    expect(argumentsList.slice(0, 5)).toEqual(['--rm', '--no-deps', 'host', 'php', '-r']);
    expect(composeConfig).toBe(config);
    expect(JSON.parse(Buffer.from(argumentsList[6], 'base64').toString('utf8'))).toEqual({
      action: 'ensure',
      recipe: 'silverstripe/installer:^6',
      moduleDeps,
    });
  });

  test('propagates failed module provisioning', async () => {
    execComposeWithTTY.mockRejectedValue(new Error('Composer failed'));

    await expect(provisionModule({ mode: 'module' }, {}, 'ensure')).rejects.toThrow('Composer failed');
  });

  test('PHP initialization checks the marker, composer config, and autoloader before skipping', () => {
    expect(provisionModule.phpScript).toContain("if ($isInstalled && $action === 'ensure')");
    expect(provisionModule.phpScript).toContain("is_file($root . '/vendor/autoload.php')");
    expect(provisionModule.phpScript).toContain('file_put_contents($marker');
  });

  (phpAvailable ? test : test.skip)('skips Composer when the initialized instance is complete', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-initialized-'));
    const root = path.join(directory, 'instance');
    const moduleDirectory = path.join(directory, 'module');
    fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
    fs.mkdirSync(moduleDirectory);
    fs.writeFileSync(path.join(root, '.ssdev-initialized'), 'initialized\n');
    fs.writeFileSync(path.join(root, 'composer.json'), '{}');
    fs.writeFileSync(path.join(root, 'vendor/autoload.php'), '<?php');
    fs.writeFileSync(path.join(moduleDirectory, 'composer.json'), JSON.stringify({ name: 'syntro/test-module' }));
    const payload = {
      action: 'ensure',
      root,
      moduleManifest: path.join(moduleDirectory, 'composer.json'),
      recipe: 'silverstripe/installer:^6',
      moduleDeps: {},
    };

    try {
      const result = spawnSync('php', [
        '-r',
        provisionModule.phpScript,
        Buffer.from(JSON.stringify(payload)).toString('base64'),
      ], { encoding: 'utf8' });

      expect(result.status).toBe(0);
      expect(fs.existsSync(path.join(root, '.ssdev-initialized'))).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('does not mark a failed first initialization complete', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-failed-init-'));
    const root = path.join(directory, 'instance');
    const moduleDirectory = path.join(directory, 'module');
    const binDirectory = path.join(directory, 'bin');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(moduleDirectory);
    fs.mkdirSync(binDirectory);
    fs.writeFileSync(path.join(root, 'partial-file'), 'incomplete');
    fs.writeFileSync(path.join(moduleDirectory, 'composer.json'), JSON.stringify({ name: 'syntro/test-module' }));
    fs.writeFileSync(path.join(binDirectory, 'composer'), '#!/bin/sh\nexit 19\n', { mode: 0o755 });
    const payload = {
      action: 'ensure',
      root,
      moduleManifest: path.join(moduleDirectory, 'composer.json'),
      recipe: 'silverstripe/installer:^6',
      moduleDeps: {},
    };

    try {
      const result = spawnSync('php', [
        '-r',
        provisionModule.phpScript,
        Buffer.from(JSON.stringify(payload)).toString('base64'),
      ], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDirectory}:${process.env.PATH}` },
      });

      expect(result.status).not.toBe(0);
      expect(fs.existsSync(path.join(root, '.ssdev-initialized'))).toBe(false);
      expect(fs.existsSync(path.join(root, 'partial-file'))).toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('preserves recipe configuration and regenerates module dependencies', () => {
    const base = {
      name: 'silverstripe/installer',
      require: { 'silverstripe/framework': '^6' },
      'require-dev': { 'phpunit/phpunit': '^10', 'phpstan/phpstan': '^1' },
      repositories: [{ type: 'composer', url: 'https://packages.example.test' }],
      config: { 'allow-plugins': { 'silverstripe/vendor-plugin': true } },
      scripts: { 'post-install-cmd': ['echo recipe'] },
      'autoload-dev': { 'psr-4': { 'Installer\\Tests\\': 'tests/' } },
    };
    const payload = {
      action: 'build-config',
      base,
      moduleName: 'syntro/example-module',
      moduleDeps: { 'phpunit/phpunit': '^11', 'dnadesign/silverstripe-elemental': '^6' },
    };
    const output = execFileSync('php', [
      '-r',
      provisionModule.phpScript,
      Buffer.from(JSON.stringify(payload)).toString('base64'),
    ], { encoding: 'utf8' });
    const generated = JSON.parse(output);

    expect(generated.name).toBe(base.name);
    expect(generated.require['silverstripe/framework']).toBe('^6');
    expect(generated.require['syntro/example-module']).toBe('dev-ssdev');
    expect(generated.repositories[0]).toEqual({
      type: 'path',
      url: '/workspace/module',
      options: {
        symlink: true,
        reference: 'config',
        versions: { 'syntro/example-module': 'dev-ssdev' },
      },
    });
    expect(generated.repositories[1]).toEqual(base.repositories[0]);
    expect(generated['require-dev']).toEqual({
      'phpunit/phpunit': '^10, ^11',
      'phpstan/phpstan': '^1',
      'dnadesign/silverstripe-elemental': '^6',
    });
    expect(generated.config).toEqual(base.config);
    expect(generated.scripts).toEqual(base.scripts);
    expect(generated['autoload-dev']).toEqual(base['autoload-dev']);

    const withoutTools = execFileSync('php', [
      '-r',
      provisionModule.phpScript,
      Buffer.from(JSON.stringify({ ...payload, moduleDeps: {} })).toString('base64'),
    ], { encoding: 'utf8' });
    expect(JSON.parse(withoutTools)['require-dev']).toEqual(base['require-dev']);
  });
});
