/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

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
        '-v', `${path.join(__dirname, '..', 'commands', 'moduleProvisioning.php')}:/provision.php:ro`,
        'syntrocontainer/silverstripe-dev:8.4-apache',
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
