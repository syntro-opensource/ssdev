/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../docker/execComposeWithTTY', () => jest.fn());
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');

describe('module provisioning helpers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // The JavaScript boundary validates options and forwards the payload to Compose.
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
    await expect(provisionModule({ mode: 'project', 'module-app': '/invalid' }, {}, 'ensure')).resolves.toBeUndefined();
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
    expect(argumentsList[5]).toContain('final class ModuleProvisioning');
    expect(argumentsList[5]).toContain('ModuleProvisioning::provisionModule');
    expect(argumentsList[5]).not.toMatch(/^<\?php/);
    expect(composeConfig).toEqual(expect.objectContaining({
      ignoreStdin: true,
      commandOptions: ['--user', 'root'],
    }));
    expect(composeConfig.config).toBe(config.config);
    expect(JSON.parse(Buffer.from(argumentsList[6], 'base64').toString('utf8'))).toEqual({
      action: 'ensure',
      recipe: 'silverstripe/installer:^6',
      moduleDeps,
    });
  });

  test('preserves the managed app link for modules without package.json', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-no-package-'));
    execComposeWithTTY.mockResolvedValue(0);
    try {
      await provisionModule({ mode: 'module' }, { cwd: directory }, 'ensure');

      const argumentsList = execComposeWithTTY.mock.calls[0][1];
      const payload = JSON.parse(Buffer.from(argumentsList[6], 'base64').toString('utf8'));
      expect(payload.preserveModuleApp).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('prepares the module volume for the non-root agent', async () => {
    execComposeWithTTY.mockResolvedValue(0);
    const config = { config: ['compose.yml'] };

    await provisionModule.prepareAgentVolume({ mode: 'module' }, config);

    const [command, argumentsList, composeConfig] = execComposeWithTTY.mock.calls[0];
    expect(command).toBe('run');
    expect(argumentsList.slice(0, 5)).toEqual(['--rm', '--no-deps', 'host', 'php', '-r']);
    expect(composeConfig).toEqual(expect.objectContaining({
      ignoreStdin: true,
      commandOptions: ['--user', 'root'],
    }));
    expect(composeConfig.config).toBe(config.config);
    expect(JSON.parse(Buffer.from(argumentsList[6], 'base64').toString('utf8'))).toEqual({
      action: 'prepare-agent',
      agent: true,
    });
  });

  test('does not prepare volumes in project mode', async () => {
    await expect(provisionModule.prepareAgentVolume({ mode: 'project' }, {})).resolves.toBeUndefined();
    expect(execComposeWithTTY).not.toHaveBeenCalled();
  });

  test('propagates failed module provisioning', async () => {
    execComposeWithTTY.mockRejectedValue(new Error('Composer failed'));

    await expect(provisionModule({ mode: 'module' }, {}, 'ensure')).rejects.toThrow('Composer failed');
  });

  test('rejects invalid module-app types before starting Docker', () => {
    [null, 42, true, [], {}, ''].forEach((moduleApp) => {
      expect(() => provisionModule({ mode: 'module', 'module-app': moduleApp }, {}, 'ensure'))
        .toThrow(/ssdev\.module-app/);
    });
    expect(execComposeWithTTY).not.toHaveBeenCalled();
  });
});
