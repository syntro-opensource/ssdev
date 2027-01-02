/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { hostImage } = require('./integrationTestImages');

const integration = process.env.SSDEV_DOCKER_INTEGRATION === '1' ? test : test.skip;

integration.each(['_resources', 'resources-test'])(
  'module provisioning exposes resources at the installed vendor path in %s',
  (resourcesDir) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-resources-'));
    const moduleRoot = path.join(directory, 'module');
    fs.mkdirSync(path.join(moduleRoot, '_config'), { recursive: true });
    fs.mkdirSync(path.join(moduleRoot, 'client', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(moduleRoot, 'client', 'dist', 'example.css'), 'test');
    fs.writeFileSync(path.join(moduleRoot, 'composer.json'), JSON.stringify({
      name: 'ssdev/test-module',
      type: 'silverstripe-vendormodule',
      extra: { expose: ['client/dist', 'client/missing'] },
    }));
    fs.writeFileSync(path.join(directory, 'base.json'), JSON.stringify({
      name: 'ssdev/test-app',
      require: { 'silverstripe/vendor-plugin': '^3' },
      config: { 'allow-plugins': { 'silverstripe/vendor-plugin': true, 'composer/installers': true } },
      ...(resourcesDir === '_resources' ? {} : { extra: { 'resources-dir': resourcesDir } }),
    }));
    fs.mkdirSync(path.join(directory, 'bin'));
    fs.writeFileSync(path.join(directory, 'bin', 'composer'), [
      '#!/bin/sh',
      'if [ "$1" = create-project ]; then',
      '  mkdir project; cp /fixture/base.json project/composer.json',
      'else',
      '  exec /usr/bin/composer "$@"',
      'fi',
    ].join('\n'), { mode: 0o755 });
    const update = Buffer.from(JSON.stringify({ action: 'update', moduleDeps: {} })).toString('base64');
    const ensure = Buffer.from(JSON.stringify({
      action: 'ensure', recipe: 'ssdev/test-recipe', moduleDeps: {},
    })).toString('base64');
    const script = [
      'set -eu',
      'cd /var/www/html',
      'php /provision.php "$2"',
      `test -L public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      `test "$(cat public/${resourcesDir}/vendor/ssdev/test-module/client/dist/example.css)" = test`,
      `test ! -L public/${resourcesDir}/dule/client/dist`,
      `test -L public/${resourcesDir}/vendor/ssdev/test-module/client/missing`,
      `test ! -L public/${resourcesDir}/dule/client/missing`,
      'php /provision.php "$1"',
      `test -L public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      `test ! -L public/${resourcesDir}/dule/client/dist`,
      // Simulate an existing installation with the old incorrect link.
      `rm public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      `rm public/${resourcesDir}/vendor/ssdev/test-module/client/missing`,
      `mkdir -p public/${resourcesDir}/dule/client`,
      `ln -s /workspace/module/client/dist public/${resourcesDir}/dule/client/dist`,
      `ln -s /workspace/module/client/missing public/${resourcesDir}/dule/client/missing`,
      'php /provision.php "$2"',
      `test -L public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      `test ! -L public/${resourcesDir}/dule/client/dist`,
      `test -L public/${resourcesDir}/vendor/ssdev/test-module/client/missing`,
      `test ! -L public/${resourcesDir}/dule/client/missing`,
      // Neither unrelated old links nor conflicting new paths may be replaced.
      `ln -s /tmp public/${resourcesDir}/dule/client/dist`,
      `rm public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      `printf keep > public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      'if php /provision.php "$2" 2>/tmp/conflict; then exit 1; fi',
      'grep -q "path already exists" /tmp/conflict',
      `test "$(cat public/${resourcesDir}/vendor/ssdev/test-module/client/dist)" = keep`,
      `test "$(readlink public/${resourcesDir}/dule/client/dist)" = /tmp`,
      `rm public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      'php /provision.php "$2"',
      `test -L public/${resourcesDir}/vendor/ssdev/test-module/client/dist`,
      `test "$(readlink public/${resourcesDir}/dule/client/dist)" = /tmp`,
    ].join('\n');
    try {
      const result = spawnSync('docker', [
        'run', '--rm', '--entrypoint', 'sh',
        '-e', 'COMPOSER_ALLOW_SUPERUSER=1',
        '-e', 'PATH=/fixture/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        '-v', `${moduleRoot}:/workspace/module:ro`,
        '-v', `${directory}:/fixture:ro`,
        '-v', `${path.join(__dirname, '..', 'php', 'src', 'ModuleProvisioning.php')}:/provision.php:ro`,
        hostImage,
        '-c', script, 'sh', update, ensure,
      ], { encoding: 'utf8', timeout: 180000 });
      expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual(
        expect.objectContaining({ status: 0 }),
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  200000,
);

integration.each(['_resources', 'resources-test'])(
  'non-root agent refreshes real Silverstripe resources in %s',
  (resourcesDir) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-resources-'));
    const moduleRoot = path.join(directory, 'module');
    const fixture = path.join(directory, 'fixture');
    const dependency = path.join(fixture, 'dependency');
    const volume = `ssdev-agent-resources-${path.basename(directory)}`;
    fs.mkdirSync(path.join(moduleRoot, 'client', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(moduleRoot, 'client', 'new'), { recursive: true });
    fs.mkdirSync(path.join(fixture, 'bin'), { recursive: true });
    fs.mkdirSync(dependency, { recursive: true });
    const writeModule = (expose) => fs.writeFileSync(path.join(moduleRoot, 'composer.json'), JSON.stringify({
      name: 'ssdev/test-module',
      type: 'silverstripe-vendormodule',
      extra: { expose },
    }));
    writeModule(['client/dist']);
    fs.writeFileSync(path.join(moduleRoot, 'client', 'dist', 'example.css'), 'initial');
    fs.writeFileSync(path.join(moduleRoot, 'client', 'new', 'new.css'), 'new');
    fs.writeFileSync(path.join(dependency, 'composer.json'), JSON.stringify({
      name: 'example/dependency', version: '1.0.0',
    }));
    fs.writeFileSync(path.join(fixture, 'base.json'), JSON.stringify({
      name: 'ssdev/test-app',
      require: { 'silverstripe/vendor-plugin': '^3' },
      repositories: [{ type: 'path', url: '/fixture/dependency', options: { symlink: true } }],
      config: { 'allow-plugins': { 'silverstripe/vendor-plugin': true, 'composer/installers': true } },
      ...(resourcesDir === '_resources' ? {} : { extra: { 'resources-dir': resourcesDir } }),
    }));
    fs.writeFileSync(path.join(fixture, 'bin', 'composer'), [
      '#!/bin/sh',
      'if [ "$1" = create-project ]; then',
      '  mkdir project; cp /fixture/base.json project/composer.json',
      'else',
      '  exec /usr/bin/composer "$@"',
      'fi',
    ].join('\n'), { mode: 0o755 });
    const payload = (action, extra = {}) => Buffer.from(JSON.stringify({
      action,
      recipe: 'ssdev/test-recipe',
      moduleDeps: { 'example/dependency': '^1' },
      ...extra,
    })).toString('base64');
    const ensure = payload('ensure');
    const prepare = payload('prepare-agent');
    const update = payload('update', { agent: true, requireInitialized: true });
    const resource = `public/${resourcesDir}/vendor/ssdev/test-module/client`;
    const mounts = [
      '-v', `${moduleRoot}:/workspace/module:ro`,
      '-v', `${fixture}:/fixture:ro`,
      '-v', `${path.join(__dirname, '..', 'php', 'src', 'ModuleProvisioning.php')}:/provision.php:ro`,
      '-v', `${volume}:/var/www/html`,
    ];
    const environment = [
      '-e', 'COMPOSER_ALLOW_SUPERUSER=1',
      '-e', 'COMPOSER_HOME=/tmp/ssdev-composer-home',
      '-e', 'COMPOSER_CACHE_DIR=/tmp/ssdev-composer-cache',
      '-e', 'PATH=/fixture/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    ];
    const image = hostImage;
    const initialScript = [
      'set -eu',
      'cd /var/www/html',
      'php /provision.php "$1"',
      `test -L ${resource}/dist`,
      'test -f vendor/example/dependency/composer.json',
      'mkdir -p public/assets/existing',
      'printf keep > public/assets/existing/upload.txt',
      'printf unrelated > public/unrelated.txt',
      'chmod 755 public/assets/existing',
      'chmod 644 public/assets/existing/upload.txt',
      'chmod 600 public/unrelated.txt',
      `rm ${resource}/dist`,
      'php /provision.php "$2"',
    ].join('\n');
    const agentScript = [
      'set -eu',
      'cd /var/www/html',
      'setpriv --reuid=33 --regid=33 --clear-groups php /provision.php "$1"',
      `test -L ${resource}/dist`,
      `test -L ${resource}/new`,
      `test "$(cat ${resource}/new/new.css)" = new`,
      'test -f vendor/example/dependency/composer.json',
      'test "$(stat -c \'%a\' public/assets/existing)" = 755',
      'test "$(stat -c \'%a\' public/assets/existing/upload.txt)" = 644',
      'test "$(stat -c \'%a\' public/unrelated.txt)" = 600',
      'test "$(cat public/unrelated.txt)" = unrelated',
      `test ! -L public/${resourcesDir}/dule/client/dist`,
    ].join('\n');
    try {
      const initial = spawnSync('docker', [
        // The harness switches to UID 33 with setpriv; do not depend on the image default user.
        'run', '--rm', '--user', '0:0', '--entrypoint', 'sh', ...mounts, ...environment, image,
        '-c', initialScript, 'sh', ensure, prepare,
      ], { encoding: 'utf8', timeout: 180000 });
      expect({ status: initial.status, stdout: initial.stdout, stderr: initial.stderr }).toEqual(
        expect.objectContaining({ status: 0 }),
      );
      writeModule(['client/dist', 'client/new']);
      const agent = spawnSync('docker', [
        'run', '--rm', '--user', '0:0', '--entrypoint', 'sh', ...mounts, ...environment, image,
        '-c', agentScript, 'sh', update,
      ], { encoding: 'utf8', timeout: 180000 });
      expect({ status: agent.status, stdout: agent.stdout, stderr: agent.stderr }).toEqual(
        expect.objectContaining({ status: 0 }),
      );
    } finally {
      spawnSync('docker', ['volume', 'rm', '-f', volume], { stdio: 'ignore' });
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  200000,
);
