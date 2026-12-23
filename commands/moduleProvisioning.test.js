/* eslint-env jest */
const { execFileSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../docker/execComposeWithTTY', () => jest.fn());
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');

// Exercise the PHP and Composer paths only when their local prerequisites exist.
const phpAvailable = spawnSync('php', ['-v'], { stdio: 'ignore' }).status === 0;
const composerAvailable = spawnSync('composer', ['--version'], { stdio: 'ignore' }).status === 0;
const posixAvailable = phpAvailable && spawnSync('php', [
  '-r',
  'exit(function_exists("posix_getpwnam") && function_exists("posix_geteuid") ? 0 : 1);',
], { stdio: 'ignore' }).status === 0;

// Build an already-initialized instance and a separate module source tree.
// The fake Composer fails by default so ensure-only cases catch unexpected calls.
function appFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-dev-app-'));
  const root = path.join(directory, 'instance');
  const moduleRoot = path.join(directory, 'module');
  fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
  fs.mkdirSync(path.join(moduleRoot, 'development', 'app'), { recursive: true });
  fs.mkdirSync(path.join(moduleRoot, 'another-app'));
  fs.writeFileSync(path.join(root, '.ssdev-initialized'), 'initialized\n');
  fs.writeFileSync(path.join(root, 'composer.json'), '{}');
  fs.writeFileSync(path.join(root, 'vendor', 'autoload.php'), '<?php');
  fs.writeFileSync(path.join(moduleRoot, 'composer.json'), JSON.stringify({ name: 'syntro/test-module' }));
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'composer'), '#!/bin/sh\nexit 73\n', { mode: 0o755 });
  // Run the real PHP provisioning script with a base64-encoded ensure payload.
  const run = (moduleApp, extraEnv = {}, extraPayload = {}) => spawnSync('php', [
    '-r',
    provisionModule.phpScript,
    Buffer.from(JSON.stringify({
      action: 'ensure',
      root,
      moduleManifest: path.join(moduleRoot, 'composer.json'),
      recipe: 'silverstripe/installer:^6',
      moduleDeps: {},
      moduleApp,
      ...extraPayload,
    })).toString('base64'),
  ], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...extraEnv } });
  return {
    directory, root, moduleRoot, run, link: path.join(root, 'dev-app'),
  };
}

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
    expect(argumentsList[5]).toBe(
      fs.readFileSync(path.join(__dirname, 'moduleProvisioning.php'), 'utf8').replace(/^<\?php\s*/, ''),
    );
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

  // Fresh installations prepare assets safely; later starts must not repair user files.
  (posixAvailable ? test : test.skip)('prepares initial assets without following symlinks or changing contents', () => {
    const { directory, root, run } = appFixture();
    const assets = path.join(root, 'public', 'assets');
    const nested = path.join(assets, 'existing');
    const outside = path.join(directory, 'outside.txt');
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.writeFileSync(outside, 'outside');
      fs.chmodSync(outside, 0o400);
      // Simulate recipe creation with an existing upload and a link outside assets.
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        `  create-project) mkdir -p project/public/assets/existing; printf 'keep upload' > project/public/assets/existing/upload.txt; ln -s '${outside}' project/public/assets/external; chmod 400 project/public/assets/existing/upload.txt; chmod 500 project/public/assets/existing project/public/assets; echo '{}' > project/composer.json ;;`,
        '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const result = run(undefined, { APACHE_RUN_USER: os.userInfo().username });
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(fs.statSync(assets).mode & 0o700).toBe(0o700); // eslint-disable-line no-bitwise
      expect(fs.statSync(nested).mode & 0o700).toBe(0o700); // eslint-disable-line no-bitwise
      expect(fs.statSync(path.join(nested, 'upload.txt')).mode & 0o600).toBe(0o600); // eslint-disable-line no-bitwise
      expect(fs.statSync(outside).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.readFileSync(path.join(nested, 'upload.txt'), 'utf8')).toBe('keep upload');
      expect(fs.readlinkSync(path.join(assets, 'external'))).toBe(outside);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('rejects a symlinked assets directory during initialization', () => {
    const { directory, root, run } = appFixture();
    const outside = path.join(directory, 'external-assets');
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        `  create-project) mkdir -p project/public; ln -s '${outside}' project/public/assets; echo '{}' > project/composer.json ;;`,
        '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const result = run(undefined, { APACHE_RUN_USER: os.userInfo().username });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('public/assets is a symlink');
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(fs.existsSync(path.join(root, '.ssdev-initialized'))).toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('does not repair existing assets on startup or dependency updates', () => {
    const {
      directory, root, moduleRoot, run,
    } = appFixture();
    const assets = path.join(root, 'public', 'assets');
    const upload = path.join(assets, 'existing', 'upload.txt');
    try {
      fs.mkdirSync(path.dirname(upload), { recursive: true });
      fs.writeFileSync(upload, 'keep upload');
      fs.chmodSync(upload, 0o400);
      fs.chmodSync(path.dirname(upload), 0o500);
      fs.chmodSync(assets, 0o500);
      fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), '{}');
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const env = {
        ...process.env,
        PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}`,
        APACHE_RUN_USER: os.userInfo().username,
      };
      const before = [assets, path.dirname(upload), upload].map((file) => fs.statSync(file).mode);
      expect(run('development/app', { APACHE_RUN_USER: os.userInfo().username }).status).toBe(0);
      expect(fs.readlinkSync(path.join(root, 'dev-app'))).toBe(path.join(moduleRoot, 'development', 'app'));
      const update = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'update',
        root,
        moduleManifest: path.join(moduleRoot, 'composer.json'),
        moduleDeps: {},
        moduleApp: 'development/app',
      })).toString('base64')], { encoding: 'utf8', env });
      expect({ status: update.status, stderr: update.stderr }).toEqual({ status: 0, stderr: '' });
      const after = [assets, path.dirname(upload), upload].map((file) => fs.statSync(file).mode);
      expect(after).toEqual(before);
      expect(fs.readFileSync(upload, 'utf8')).toBe('keep upload');
    } finally {
      fs.chmodSync(assets, 0o700);
      fs.chmodSync(path.dirname(upload), 0o700);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('prepares only files changed by dependency updates for the agent group', () => {
    const {
      directory, root, moduleRoot,
    } = appFixture();
    const runAction = (action) => spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
      action,
      root,
      moduleManifest: path.join(moduleRoot, 'composer.json'),
      moduleDeps: {},
      ...(action === 'update' ? { agent: true } : {}),
    })).toString('base64')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}`,
      },
    });
    const asset = path.join(root, 'public', 'assets', 'existing.txt');
    const updatedFile = path.join(root, 'vendor', 'example', 'dependency.txt');
    try {
      fs.mkdirSync(path.dirname(asset), { recursive: true });
      fs.writeFileSync(asset, 'keep upload');
      fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), '{}');
      expect(runAction('prepare-agent').status).toBe(0);
      fs.chmodSync(asset, 0o400);
      const assetMode = fs.statSync(asset).mode;
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        '  update) mkdir -p vendor/example; echo dependency > vendor/example/dependency.txt; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });

      const result = runAction('update');
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      const updatedStat = fs.statSync(updatedFile);
      if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        expect(updatedStat.uid).toBe(process.getuid());
        expect(updatedStat.mode & 0o600).toBe(0o600); // eslint-disable-line no-bitwise
      } else {
        expect(updatedStat.gid).toBe(33);
        expect(updatedStat.mode & 0o060).toBe(0o060); // eslint-disable-line no-bitwise
      }
      expect(fs.statSync(asset).mode).toBe(assetMode);
      expect(fs.readFileSync(asset, 'utf8')).toBe('keep upload');
    } finally {
      fs.chmodSync(asset, 0o600);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('clears sticky-bit protection from the managed agent root', () => {
    const { directory, root } = appFixture();
    try {
      fs.chmodSync(root, 0o1777);
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'prepare-agent',
        root,
      })).toString('base64')], { encoding: 'utf8' });
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(fs.statSync(root).mode & 0o1000).toBe(0); // eslint-disable-line no-bitwise
    } finally {
      fs.chmodSync(root, 0o700);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('prepares owned managed files without requiring GID 33 membership', () => {
    const { directory, root } = appFixture();
    const managed = path.join(root, 'vendor', 'example', 'dependency.txt');
    const outside = path.join(directory, 'outside.txt');
    const link = path.join(root, 'vendor', 'example', 'linked.txt');
    try {
      fs.mkdirSync(path.dirname(managed), { recursive: true });
      fs.writeFileSync(managed, 'dependency');
      fs.writeFileSync(outside, 'outside');
      fs.chmodSync(managed, 0o555);
      fs.chmodSync(outside, 0o400);
      fs.symlinkSync(outside, link);
      const before = fs.statSync(managed);
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'prepare-agent',
        root,
        moduleManifest: path.join(directory, 'module', 'composer.json'),
      })).toString('base64')], { encoding: 'utf8' });
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      const after = fs.statSync(managed);
      if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        expect(after.gid).toBe(before.gid);
        expect(after.mode & 0o600).toBe(0o600); // eslint-disable-line no-bitwise
      } else {
        expect(after.gid).toBe(33);
        expect(after.mode & 0o060).toBe(0o060); // eslint-disable-line no-bitwise
      }
      expect(after.mode & 0o111).toBe(0o111); // eslint-disable-line no-bitwise
      expect(fs.statSync(outside).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.readlinkSync(link)).toBe(outside);
    } finally {
      fs.chmodSync(managed, 0o600);
      fs.chmodSync(outside, 0o600);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('prepares custom resources without following symlinks', () => {
    const { directory, root } = appFixture();
    const resources = path.join(root, 'public', 'resources-test');
    const nested = path.join(resources, 'nested');
    const resourceFile = path.join(nested, 'resource.txt');
    const outside = path.join(directory, 'outside');
    const outsideFile = path.join(outside, 'file.txt');
    const asset = path.join(root, 'public', 'assets', 'keep.txt');
    const nonRoot = typeof process.getuid === 'function' && process.getuid() !== 0;
    try {
      const composer = { extra: { 'resources-dir': 'resources-test' } };
      fs.writeFileSync(path.join(root, 'composer.json'), JSON.stringify(composer));
      fs.mkdirSync(nested, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      fs.mkdirSync(path.dirname(asset), { recursive: true });
      fs.writeFileSync(resourceFile, 'resource');
      fs.writeFileSync(outsideFile, 'outside');
      fs.writeFileSync(asset, 'asset');
      fs.symlinkSync(outside, path.join(resources, 'linked'));
      fs.chmodSync(resourceFile, 0o400);
      fs.chmodSync(nested, 0o500);
      fs.chmodSync(resources, 0o500);
      fs.chmodSync(outsideFile, 0o400);
      fs.chmodSync(outside, 0o500);
      fs.chmodSync(asset, 0o400);
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'prepare-agent',
        root,
      })).toString('base64')], { encoding: 'utf8' });
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      if (nonRoot) {
        expect(fs.statSync(resources).mode & 0o700).toBe(0o700); // eslint-disable-line no-bitwise
        expect(fs.statSync(nested).mode & 0o700).toBe(0o700); // eslint-disable-line no-bitwise
        // eslint-disable-next-line no-bitwise
        expect(fs.statSync(resourceFile).mode & 0o600).toBe(0o600);
      } else {
        expect(fs.statSync(resources).mode & 0o070).toBe(0o070); // eslint-disable-line no-bitwise
        expect(fs.statSync(nested).mode & 0o070).toBe(0o070); // eslint-disable-line no-bitwise
        // eslint-disable-next-line no-bitwise
        expect(fs.statSync(resourceFile).mode & 0o060).toBe(0o060);
      }
      expect(fs.statSync(outside).mode & 0o777).toBe(0o500); // eslint-disable-line no-bitwise
      expect(fs.statSync(outsideFile).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.statSync(asset).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.readlinkSync(path.join(resources, 'linked'))).toBe(outside);
    } finally {
      [resources, nested, outside].forEach((directoryPath) => fs.chmodSync(directoryPath, 0o700));
      [resourceFile, outsideFile, asset].forEach((filePath) => fs.chmodSync(filePath, 0o600));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('rejects public assets as agent resources without changing uploads', () => {
    const { directory, root } = appFixture();
    const assets = path.join(root, 'public', 'assets');
    const nested = path.join(assets, 'existing');
    const upload = path.join(nested, 'upload.txt');
    try {
      fs.writeFileSync(path.join(root, 'composer.json'), JSON.stringify({
        extra: { 'resources-dir': 'assets' },
      }));
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(upload, 'keep upload');
      fs.chmodSync(upload, 0o400);
      fs.chmodSync(nested, 0o500);
      fs.chmodSync(assets, 0o500);
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'prepare-agent',
        root,
      })).toString('base64')], { encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('public/assets');
      expect(fs.statSync(assets).mode & 0o777).toBe(0o500); // eslint-disable-line no-bitwise
      expect(fs.statSync(nested).mode & 0o777).toBe(0o500); // eslint-disable-line no-bitwise
      expect(fs.statSync(upload).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.readFileSync(upload, 'utf8')).toBe('keep upload');
    } finally {
      [assets, nested].forEach((directoryPath) => fs.chmodSync(directoryPath, 0o700));
      fs.chmodSync(upload, 0o600);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('rejects a symlinked public directory without changing external files', () => {
    const { directory, root } = appFixture();
    const outsidePublic = path.join(directory, 'outside-public');
    const outsideResources = path.join(outsidePublic, '_resources');
    const nested = path.join(outsideResources, 'nested');
    const resource = path.join(nested, 'resource.txt');
    const unrelated = path.join(outsidePublic, 'unrelated.txt');
    const upload = path.join(outsidePublic, 'assets', 'upload.txt');
    try {
      fs.mkdirSync(nested, { recursive: true });
      fs.mkdirSync(path.dirname(upload), { recursive: true });
      fs.writeFileSync(resource, 'external resource');
      fs.writeFileSync(unrelated, 'unrelated');
      fs.writeFileSync(upload, 'keep upload');
      [resource, unrelated, upload].forEach((file) => fs.chmodSync(file, 0o400));
      [nested, outsideResources, path.dirname(upload), outsidePublic].forEach((directoryPath) => {
        fs.chmodSync(directoryPath, 0o500);
      });
      fs.symlinkSync(outsidePublic, path.join(root, 'public'), 'dir');
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'prepare-agent',
        root,
      })).toString('base64')], { encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('public is a symlink');
      expect(fs.statSync(resource).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.statSync(unrelated).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.statSync(upload).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.readFileSync(resource, 'utf8')).toBe('external resource');
      expect(fs.readFileSync(upload, 'utf8')).toBe('keep upload');
      expect(fs.lstatSync(path.join(root, 'public')).isSymbolicLink()).toBe(true);
    } finally {
      [nested, outsideResources, path.dirname(upload), outsidePublic].forEach((directoryPath) => {
        fs.chmodSync(directoryPath, 0o700);
      });
      [resource, unrelated, upload].forEach((file) => fs.chmodSync(file, 0o600));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (posixAvailable ? test : test.skip)('rejects unsafe agent resources before running Composer updates', () => {
    const {
      directory, root, moduleRoot,
    } = appFixture();
    const composerMarker = path.join(directory, 'composer-invoked');
    const upload = path.join(root, 'public', 'assets', 'upload.txt');
    try {
      fs.writeFileSync(path.join(root, 'composer.json'), JSON.stringify({
        extra: { 'resources-dir': 'assets' },
      }));
      fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), '{}');
      fs.mkdirSync(path.dirname(upload), { recursive: true });
      fs.writeFileSync(upload, 'keep upload');
      fs.chmodSync(upload, 0o400);
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        `touch '${composerMarker}'`,
        'exit 73',
      ].join('\n'), { mode: 0o755 });
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'update',
        root,
        moduleManifest: path.join(moduleRoot, 'composer.json'),
        moduleDeps: {},
        requireInitialized: true,
        agent: true,
      })).toString('base64')], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}` },
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('public/assets');
      expect(fs.existsSync(composerMarker)).toBe(false);
      expect(fs.statSync(upload).mode & 0o777).toBe(0o400); // eslint-disable-line no-bitwise
      expect(fs.readFileSync(upload, 'utf8')).toBe('keep upload');
    } finally {
      fs.chmodSync(upload, 0o600);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('refuses an uninitialized instance before running Composer', () => {
    const {
      directory, root, moduleRoot,
    } = appFixture();
    const composerMarker = path.join(directory, 'composer-invoked');
    try {
      fs.rmSync(path.join(root, '.ssdev-initialized'));
      fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), '{}');
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), `#!/bin/sh\ntouch '${composerMarker}'\n`, { mode: 0o755 });
      const result = spawnSync('php', ['-r', provisionModule.phpScript, Buffer.from(JSON.stringify({
        action: 'update',
        root,
        moduleManifest: path.join(moduleRoot, 'composer.json'),
        moduleDeps: {},
        requireInitialized: true,
      })).toString('base64')], { encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('not initialized');
      expect(fs.existsSync(composerMarker)).toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('serializes concurrent dependency updates with the shared lock', async () => {
    const {
      directory, root, moduleRoot,
    } = appFixture();
    const log = path.join(directory, 'lock.log');
    const payload = Buffer.from(JSON.stringify({
      action: 'update',
      root,
      moduleManifest: path.join(moduleRoot, 'composer.json'),
      moduleDeps: {},
    })).toString('base64');
    const run = () => new Promise((resolve, reject) => {
      const child = spawn('php', ['-r', provisionModule.phpScript, payload], {
        env: {
          ...process.env,
          PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}`,
          LOCK_LOG: log,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('exit', (status) => {
        if (status === 0) resolve();
        else reject(new Error(`Provisioning failed (${status}): ${stderr}`));
      });
    });
    try {
      fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), '{}');
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        '  update) echo start >> "$LOCK_LOG"; sleep 1; echo end >> "$LOCK_LOG" ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      await Promise.all([run(), run()]);
      expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toEqual(['start', 'end', 'start', 'end']);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 15000);

  (posixAvailable ? test : test.skip)('creates the assets directory before marking a fresh installation complete', () => {
    const { directory, root, run } = appFixture();
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        '  create-project) mkdir -p project/public; echo "{}" > project/composer.json ;;',
        '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const result = run(undefined, { APACHE_RUN_USER: os.userInfo().username });
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(fs.statSync(path.join(root, 'public', 'assets')).isDirectory()).toBe(true);
      expect(fs.existsSync(path.join(root, '.ssdev-initialized'))).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('creates the app link only after fresh Composer provisioning', () => {
    const {
      directory, root, moduleRoot, run, link,
    } = appFixture();
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.writeFileSync(path.join(moduleRoot, 'development', 'app', 'source.php'), 'original');
      // Fail the fake Composer if dev-app exists before provisioning finishes.
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'if test -e dev-app || test -L dev-app; then exit 81; fi',
        'case "$1" in',
        '  create-project) mkdir -p project/app; echo recipe > project/app/keep.txt; echo "{}" > project/composer.json ;;',
        '  update) mkdir -p vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const result = run('development/app');
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(fs.readlinkSync(link)).toBe(path.join(moduleRoot, 'development', 'app'));
      expect(fs.readFileSync(path.join(root, 'app', 'keep.txt'), 'utf8').trim()).toBe('recipe');
      expect(fs.readFileSync(path.join(moduleRoot, 'development', 'app', 'source.php'), 'utf8')).toBe('original');
      expect(fs.existsSync(path.join(root, '.ssdev-initialized'))).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('does not remove an unowned dev-app during incomplete initialization recovery', () => {
    const {
      directory, root, moduleRoot, run, link,
    } = appFixture();
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.symlinkSync(path.join(moduleRoot, 'another-app'), link);
      const result = run('development/app');
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('not owned by ssdev');
      expect(fs.readlinkSync(link)).toBe(path.join(moduleRoot, 'another-app'));
      expect(fs.existsSync(path.join(moduleRoot, 'another-app'))).toBe(true);
      expect(fs.existsSync(path.join(root, 'composer.json'))).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('synchronizes the owned app link without running Composer', () => {
    const fixture = appFixture();
    const {
      directory, root, moduleRoot, run, link,
    } = fixture;
    try {
      // Add, reuse, retarget, and finally remove the managed link.
      expect(run().status).toBe(0);
      expect(fs.existsSync(link)).toBe(false);
      expect(run('development/app').status).toBe(0);
      expect(fs.readlinkSync(link)).toBe(path.join(moduleRoot, 'development', 'app'));
      const inode = fs.lstatSync(link).ino;
      expect(run('development/app').status).toBe(0);
      expect(fs.lstatSync(link).ino).toBe(inode);
      expect(run('another-app').status).toBe(0);
      expect(fs.readlinkSync(link)).toBe(path.join(moduleRoot, 'another-app'));
      expect(run().status).toBe(0);
      expect(fs.existsSync(link)).toBe(false);
      expect(fs.existsSync(path.join(root, '.ssdev-dev-app'))).toBe(false);
      expect(fs.existsSync(path.join(moduleRoot, 'another-app'))).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('preserves a managed app link when no module app is configured', () => {
    const {
      directory, root, moduleRoot, run, link,
    } = appFixture();
    try {
      const target = path.join(moduleRoot, 'development', 'app');
      fs.symlinkSync(target, link);
      fs.writeFileSync(path.join(root, '.ssdev-dev-app'), target);

      const result = run(undefined, {}, { preserveModuleApp: true });

      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(fs.readlinkSync(link)).toBe(target);
      expect(fs.readFileSync(path.join(root, '.ssdev-dev-app'), 'utf8')).toBe(target);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('preserves the managed link in a sticky runtime directory', () => {
    const {
      directory, root, moduleRoot, run, link,
    } = appFixture();
    try {
      fs.chmodSync(root, 0o1777);
      expect(run('development/app').status).toBe(0);
      const source = path.join(moduleRoot, 'development', 'app');
      const sourceOwner = fs.statSync(source).uid;
      const linkInfo = fs.lstatSync(link);
      expect(linkInfo.uid).toBe(fs.statSync(root).uid);
      expect(run('development/app').status).toBe(0);
      expect(fs.lstatSync(link).ino).toBe(linkInfo.ino);
      expect(fs.statSync(source).uid).toBe(sourceOwner);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('removes an owned dangling link without touching source files', () => {
    const {
      directory, moduleRoot, run, link,
    } = appFixture();
    try {
      expect(run('development/app').status).toBe(0);
      fs.renameSync(path.join(moduleRoot, 'development', 'app'), path.join(moduleRoot, 'moved-app'));
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(run().status).toBe(0);
      expect(fs.existsSync(link)).toBe(false);
      expect(fs.existsSync(path.join(moduleRoot, 'moved-app'))).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('does not remove a user-replaced link when the option is removed', () => {
    const {
      directory, moduleRoot, run, link,
    } = appFixture();
    try {
      expect(run('development/app').status).toBe(0);
      fs.unlinkSync(link);
      fs.symlinkSync(path.join(moduleRoot, 'another-app'), link);
      expect(run().status).toBe(0);
      expect(fs.readlinkSync(link)).toBe(path.join(moduleRoot, 'another-app'));
      expect(run('development/app').stderr).toContain('not owned by ssdev');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('rejects files, directories, and unrelated links at dev-app', () => {
    ['file', 'directory', 'symlink'].forEach((type) => {
      const {
        directory, moduleRoot, run, link,
      } = appFixture();
      try {
        if (type === 'file') fs.writeFileSync(link, 'user file');
        if (type === 'directory') fs.mkdirSync(link);
        if (type === 'symlink') fs.symlinkSync(path.join(moduleRoot, 'another-app'), link);
        const result = run('development/app');
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('not owned by ssdev');
        const checks = { symlink: 'isSymbolicLink', file: 'isFile', directory: 'isDirectory' };
        expect(fs.lstatSync(link)[checks[type]]()).toBe(true);
        expect(run().status).toBe(0);
        expect(fs.lstatSync(link)).toBeDefined();
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });
  });

  (phpAvailable ? test : test.skip)('rejects invalid or escaping app paths before changing the instance', () => {
    const {
      directory, moduleRoot, run, link,
    } = appFixture();
    try {
      fs.writeFileSync(path.join(moduleRoot, 'file'), 'not a directory');
      fs.symlinkSync(directory, path.join(moduleRoot, 'escape'));
      fs.symlinkSync(moduleRoot, path.join(moduleRoot, 'root-link'));
      // Cover absolute paths, traversal, missing or non-directory targets, and symlink escapes.
      ['', '/tmp', 'C:\\outside', '../', 'missing', 'file', 'escape', '.', 'development/..', 'root-link'].forEach((appPath) => {
        const result = run(appPath);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('ssdev.module-app');
        expect(fs.existsSync(link)).toBe(false);
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('rejects module-deps that duplicate runtime requirements before updating Composer', () => {
    const { directory, root, moduleRoot } = appFixture();
    const base = { require: { 'silverstripe/framework': '^6' } };
    const original = '{"name":"working/project","extra":{"keep":true}}';
    const marker = path.join(directory, 'composer-invoked');
    const composerPath = path.join(directory, 'bin', 'composer');
    // Track Composer invocations to verify rejection happens before any update.
    fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), JSON.stringify(base));
    fs.writeFileSync(path.join(root, 'composer.json'), original);
    fs.writeFileSync(composerPath, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`, { mode: 0o755 });
    const update = (moduleDeps) => spawnSync('php', [
      '-r', provisionModule.phpScript,
      Buffer.from(JSON.stringify({
        action: 'update', root, moduleManifest: path.join(moduleRoot, 'composer.json'), moduleDeps,
      })).toString('base64'),
    ], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}` } });

    try {
      [
        { 'silverstripe/framework': '^6' },
        { 'silverstripe/framework': '^7' },
        { 'syntro/test-module': 'dev-ssdev' },
      ].forEach((dependencies) => {
        const result = update(dependencies);
        const name = Object.keys(dependencies)[0];
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(name);
        expect(result.stderr).toContain('already a runtime requirement');
        expect(result.stderr).toContain('cannot be specified in ssdev.module-deps');
        expect(fs.readFileSync(path.join(root, 'composer.json'), 'utf8')).toBe(original);
        expect(JSON.parse(fs.readFileSync(path.join(root, '.ssdev-base-composer.json'), 'utf8'))).toEqual(base);
        expect(fs.existsSync(marker)).toBe(false);
        expect(fs.existsSync(path.join(root, '.ssdev-composer-candidate.json'))).toBe(false);
      });
      const success = update({ 'phpunit/phpunit': '^11' });
      expect({ status: success.status, stderr: success.stderr }).toEqual({ status: 0, stderr: '' });
      const generated = JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'));
      expect(generated.require['silverstripe/framework']).toBe('^6');
      expect(generated['require-dev']['phpunit/phpunit']).toBe('^11');
      expect(fs.existsSync(marker)).toBe(true);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test('PHP initialization checks the marker, composer config, and autoloader before skipping', () => {
    expect(provisionModule.phpScript).toContain("if ($isInstalled && $action === 'ensure')");
    expect(provisionModule.phpScript).toContain("is_file($root . '/vendor/autoload.php')");
    expect(provisionModule.phpScript).toContain('file_put_contents($marker');
  });

  // Initialization markers distinguish completed installs from failed or partial ones.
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

  (phpAvailable ? test : test.skip)('creates a fresh project in an empty directory without replacing the lock', () => {
    const { directory, root, run } = appFixture();
    const lock = path.join(root, '.ssdev-provision.lock');
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.writeFileSync(lock, '');
      const lockInode = fs.statSync(lock).ino;
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        '  create-project)',
        '    if test "$5" != project || test -e project; then exit 91; fi',
        '    mkdir -p project/.recipe-hidden; printf recipe > project/.recipe-hidden/file; echo "{}" > project/composer.json ;;',
        '  update) mkdir -p vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const result = run();
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(fs.readFileSync(path.join(root, '.recipe-hidden', 'file'), 'utf8')).toBe('recipe');
      expect(fs.statSync(lock).ino).toBe(lockInode);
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

  (phpAvailable ? test : test.skip)('preserves a managed app link during fresh initialization', () => {
    const {
      directory, root, moduleRoot, run, link,
    } = appFixture();
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      const target = path.join(moduleRoot, 'development', 'app');
      fs.symlinkSync(target, link);
      fs.writeFileSync(path.join(root, '.ssdev-dev-app'), target);
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        "  create-project) mkdir -p project; echo '{}' > project/composer.json ;;",
        '  update) mkdir -p vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });

      const result = run(undefined, {}, { preserveModuleApp: true });

      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      expect(fs.readlinkSync(link)).toBe(target);
      expect(fs.readFileSync(path.join(root, '.ssdev-dev-app'), 'utf8')).toBe(target);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('preserves recipe configuration and regenerates module dependencies', () => {
    // Build a manifest without installing packages, then check what is retained or merged.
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

  (phpAvailable ? test : test.skip)('preserves recipe requirements for the local module', () => {
    [
      { section: 'require', constraint: '~6.0.0@stable' },
      { section: 'require', constraint: '6.x-dev' },
      { section: 'require-dev', constraint: '^6' },
    ].forEach(({ section, constraint }) => {
      const base = {
        require: { php: '^8.3' },
        'require-dev': {},
        repositories: [{ type: 'composer', url: 'https://packages.example.test' }],
      };
      base[section]['silverstripe/login-forms'] = constraint;
      const payload = {
        action: 'build-config',
        base,
        moduleName: 'silverstripe/login-forms',
        moduleDeps: {},
      };
      const output = execFileSync('php', [
        '-r',
        provisionModule.phpScript,
        Buffer.from(JSON.stringify(payload)).toString('base64'),
      ], { encoding: 'utf8' });
      const generated = JSON.parse(output);

      expect(generated[section]['silverstripe/login-forms']).toBe(constraint);
      if (section === 'require-dev') {
        expect(generated.require['silverstripe/login-forms']).toBeUndefined();
      }
      expect(generated.repositories[0]).toEqual({
        type: 'path',
        url: '/workspace/module',
        options: { symlink: true, reference: 'config' },
      });
      expect(generated.repositories[1]).toEqual(base.repositories[0]);
    });
  });

  (phpAvailable ? test : test.skip)('preserves empty JSON objects and omits absent development requirements', () => {
    const generate = (base, moduleDeps = {}) => JSON.parse(execFileSync('php', [
      '-r',
      provisionModule.phpScript,
      Buffer.from(JSON.stringify({
        action: 'build-config', base, moduleName: 'syntro/example-module', moduleDeps,
      })).toString('base64'),
    ], { encoding: 'utf8' }));
    const base = {
      config: {},
      extra: { nested: {}, list: [], entries: [{ empty: {} }] },
      autoload: { 'psr-4': {} },
      repositories: [{ type: 'composer', url: 'https://example.test', options: {} }],
    };

    const absent = generate(base);
    expect(absent['require-dev']).toBeUndefined();
    expect(absent.require).toEqual({ 'syntro/example-module': 'dev-ssdev' });
    expect(absent.config).toEqual({});
    expect(absent.extra).toEqual(base.extra);
    expect(absent.autoload).toEqual(base.autoload);
    expect(absent.repositories[1]).toEqual(base.repositories[0]);

    expect(generate({ ...base, 'require-dev': {} })['require-dev']).toEqual({});
    expect(generate(base, { 'phpunit/phpunit': '^11' })['require-dev']).toEqual({ 'phpunit/phpunit': '^11' });
  });

  (phpAvailable ? test : test.skip)('preserves named repositories while giving the local module priority', () => {
    const payload = {
      action: 'build-config',
      base: {
        repositories: {
          'ssdev-module': { type: 'composer', url: 'https://example.test', options: {} },
          packagist: false,
        },
      },
      moduleName: 'syntro/example-module',
      moduleDeps: {},
    };
    const output = execFileSync('php', [
      '-r', provisionModule.phpScript, Buffer.from(JSON.stringify(payload)).toString('base64'),
    ], { encoding: 'utf8' });
    const { repositories } = JSON.parse(output);
    expect(Object.keys(repositories)).toEqual(['ssdev-module-local', 'ssdev-module', 'packagist']);
    expect(repositories['ssdev-module-local'].type).toBe('path');
    expect(repositories['ssdev-module']).toEqual(payload.base.repositories['ssdev-module']);
    expect(repositories.packagist).toBe(false);
  });

  (phpAvailable ? test : test.skip)('preserves recipe object shapes during fresh initialization', () => {
    const { directory, root, run } = appFixture();
    const recipe = { config: {}, extra: { nested: {}, list: [] } };
    try {
      fs.unlinkSync(path.join(root, '.ssdev-initialized'));
      fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
        '#!/bin/sh',
        'case "$1" in',
        `  create-project) mkdir project; printf '%s' '${JSON.stringify(recipe)}' > project/composer.json ;;`,
        '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
        '  vendor-expose) : ;;',
        '  *) exit 82 ;;',
        'esac',
      ].join('\n'), { mode: 0o755 });
      const result = run();
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
      const generated = JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'));
      expect(generated.config).toEqual({});
      expect(generated.extra).toEqual(recipe.extra);
      expect(generated['require-dev']).toBeUndefined();
      expect(JSON.parse(fs.readFileSync(path.join(root, '.ssdev-base-composer.json'), 'utf8'))).toEqual(recipe);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable && composerAvailable ? test : test.skip)('generated empty development requirements pass Composer validation', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-composer-shapes-'));
    try {
      [{}, { 'require-dev': {} }].forEach((base) => {
        const payload = {
          action: 'build-config',
          base: { name: 'example/project', config: {}, ...base },
          moduleName: 'syntro/example-module',
          moduleDeps: {},
        };
        const manifest = execFileSync('php', [
          '-r', provisionModule.phpScript, Buffer.from(JSON.stringify(payload)).toString('base64'),
        ], { encoding: 'utf8' });
        fs.writeFileSync(path.join(directory, 'composer.json'), manifest);
        const result = spawnSync('composer', ['validate', '--no-check-publish', '--no-check-lock'], {
          cwd: directory,
          encoding: 'utf8',
          env: { ...process.env, COMPOSER_HOME: path.join(directory, 'composer-home'), COMPOSER_DISABLE_NETWORK: '1' },
        });
        expect({ status: result.status, stderr: result.stderr }).toEqual({
          status: 0,
          stderr: expect.any(String),
        });
      });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('preserves saved recipe object shapes during dependency updates', () => {
    const { directory, root, moduleRoot } = appFixture();
    const base = { name: 'example/recipe', config: {}, extra: { nested: {}, list: [] } };
    const composerPath = path.join(directory, 'bin', 'composer');
    fs.writeFileSync(path.join(root, '.ssdev-base-composer.json'), JSON.stringify(base));
    fs.writeFileSync(composerPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const update = (moduleDeps) => spawnSync('php', [
      '-r', provisionModule.phpScript,
      Buffer.from(JSON.stringify({
        action: 'update', root, moduleManifest: path.join(moduleRoot, 'composer.json'), moduleDeps,
      })).toString('base64'),
    ], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}` } });

    try {
      const first = update({ 'phpunit/phpunit': '^11' });
      expect({ status: first.status, stderr: first.stderr }).toEqual({ status: 0, stderr: '' });
      expect(JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'))).toEqual(expect.objectContaining({
        config: {}, extra: base.extra, 'require-dev': { 'phpunit/phpunit': '^11' },
      }));
      const second = update({});
      expect({ status: second.status, stderr: second.stderr }).toEqual({ status: 0, stderr: '' });
      const generated = JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'));
      expect(generated.config).toEqual({});
      expect(generated.extra).toEqual(base.extra);
      expect(generated['require-dev']).toBeUndefined();
      expect(JSON.parse(fs.readFileSync(path.join(root, '.ssdev-base-composer.json'), 'utf8'))).toEqual(base);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable ? test : test.skip)('intersects complete recipe and module dependency expressions', () => {
    // AND binds tighter than OR, so intersect every pair of alternatives.
    [
      ['^10', '^10 || ^11', '^10, ^10 || ^10, ^11'],
      ['^10 || ^11', '^11', '^10, ^11 || ^11, ^11'],
      ['^10 | ^11', '^11 || ^12', '^10, ^11 || ^10, ^12 || ^11, ^11 || ^11, ^12'],
      ['>=1.0 <2.0 || >=3.0 <4.0', '>=1.5 <3.5', '>=1.0 <2.0, >=1.5 <3.5 || >=3.0 <4.0, >=1.5 <3.5'],
      ['1.0 - 2.0', '^1@dev || ^2@stable', '1.0 - 2.0, ^1@dev || 1.0 - 2.0, ^2@stable'],
      ['^10', '^10', '^10'],
    ].forEach(([recipeConstraint, extraConstraint, expected]) => {
      const payload = {
        action: 'build-config',
        base: { 'require-dev': { 'example/tool': recipeConstraint } },
        moduleName: 'syntro/example-module',
        moduleDeps: { 'example/tool': extraConstraint },
      };
      const output = execFileSync('php', [
        '-r',
        provisionModule.phpScript,
        Buffer.from(JSON.stringify(payload)).toString('base64'),
      ], { encoding: 'utf8' });
      expect(JSON.parse(output)['require-dev']['example/tool']).toBe(expected);
    });
  });

  (phpAvailable && composerAvailable ? test : test.skip)('Composer resolves both sides of an intersected OR requirement', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-composer-intersection-'));
    const generate = (recipeConstraint, extraConstraint) => JSON.parse(execFileSync('php', [
      '-r',
      provisionModule.phpScript,
      Buffer.from(JSON.stringify({
        action: 'build-config',
        base: { 'require-dev': { 'example/tool': recipeConstraint } },
        moduleName: 'syntro/example-module',
        moduleDeps: { 'example/tool': extraConstraint },
      })).toString('base64'),
    ], { encoding: 'utf8' }));
    const resolve = (recipeConstraint, extraConstraint, version) => {
      const generated = generate(recipeConstraint, extraConstraint);
      delete generated.require['syntro/example-module'];
      // Resolve a local metapackage with Packagist disabled, without network access.
      generated.repositories = [
        { type: 'package', package: { name: 'example/tool', version, type: 'metapackage' } },
        { packagist: false },
      ];
      fs.writeFileSync(path.join(directory, 'composer.json'), JSON.stringify(generated));
      return spawnSync('composer', ['update', '--dry-run', '--no-interaction', '--no-plugins', '--no-scripts'], {
        cwd: directory,
        encoding: 'utf8',
        env: { ...process.env, COMPOSER_HOME: path.join(directory, 'composer-home'), COMPOSER_DISABLE_NETWORK: '1' },
      });
    };

    try {
      expect(resolve('^10', '^10 || ^11', '10.0.0').status).toBe(0);
      expect(resolve('^10', '^10 || ^11', '11.0.0').status).not.toBe(0);
      expect(resolve('^10 || ^11', '^11', '10.0.0').status).not.toBe(0);
      expect(resolve('^10 || ^11', '^11', '11.0.0').status).toBe(0);
      expect(resolve('^10 || ^11', '^11 || ^12', '11.0.0').status).toBe(0);
      expect(resolve('^10 || ^11', '^11 || ^12', '12.0.0').status).not.toBe(0);
      expect(resolve('^10', '^11', '10.0.0').status).not.toBe(0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  (phpAvailable && composerAvailable ? test : test.skip)('Composer enforces recipe constraints on the local path package', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-composer-recipe-'));
    const project = path.join(directory, 'project');
    const moduleDirectory = path.join(directory, 'module');
    fs.mkdirSync(project);
    fs.mkdirSync(moduleDirectory);
    const moduleName = 'syntro/example-module';
    const moduleManifest = path.join(moduleDirectory, 'composer.json');
    const generated = JSON.parse(execFileSync('php', [
      '-r',
      provisionModule.phpScript,
      Buffer.from(JSON.stringify({
        action: 'build-config',
        base: { require: { [moduleName]: '~6.0.0@stable' } },
        moduleName,
        moduleDeps: {},
      })).toString('base64'),
    ], { encoding: 'utf8' }));
    generated.repositories[0].url = moduleDirectory;
    generated.repositories.push({ packagist: false });
    fs.writeFileSync(path.join(project, 'composer.json'), JSON.stringify(generated));
    const runComposer = () => spawnSync('composer', ['update', '--no-interaction', '--no-plugins', '--no-scripts'], {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, COMPOSER_HOME: path.join(directory, 'composer-home') },
    });

    try {
      // The same local package must resolve for a compatible version and fail otherwise.
      fs.writeFileSync(moduleManifest, JSON.stringify({ name: moduleName, version: '6.0.3' }));
      const compatible = runComposer();
      expect({ status: compatible.status, stderr: compatible.stderr }).toEqual({
        status: 0,
        stderr: expect.any(String),
      });
      expect(fs.lstatSync(path.join(project, 'vendor', moduleName)).isSymbolicLink()).toBe(true);

      fs.writeFileSync(moduleManifest, JSON.stringify({ name: moduleName, version: '7.0.0' }));
      const incompatible = runComposer();
      expect(incompatible.status).not.toBe(0);
      expect(incompatible.stderr).toContain('~6.0.0@stable');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
