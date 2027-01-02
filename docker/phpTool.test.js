/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const wrapper = path.join(__dirname, 'php-tool.sh');
const matrix = JSON.parse(fs.readFileSync(path.join(root, 'docker', 'php-versions.json'), 'utf8'));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function runWrapper(args, extraEnv = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-php-tool-'));
  const bin = path.join(directory, 'bin');
  const record = path.join(directory, 'docker.json');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(process.env.SSDEV_TEST_DOCKER_RECORD, JSON.stringify(process.argv.slice(2)));
process.exit(Number(process.env.SSDEV_TEST_DOCKER_STATUS || 0));
`, { mode: 0o755 });
  try {
    const result = spawnSync('bash', [wrapper, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PWD: root,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        SSDEV_TEST_DOCKER_RECORD: record,
        ...extraEnv,
      },
    });
    return {
      ...result,
      args: fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : [],
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('local PHP npm scripts share one Docker wrapper', () => {
  expect(packageJson.scripts.phpunit).toBe('bash docker/php-tool.sh test');
  expect(packageJson.scripts.phpcs).toBe('bash docker/php-tool.sh phpcs');
  expect(packageJson.scripts.phpcbf).toBe('bash docker/php-tool.sh phpcbf');
  expect(packageJson.scripts.phplint).toBe('bash docker/php-tool.sh lint');
});

test('runs the configured host image as the invoking user with writable Composer directories', () => {
  const result = runWrapper(['test', '--filter', 'ModuleConfigTest']);

  expect(result.status).toBe(0);
  const image = `ghcr.io/syntro-opensource/ssdev-host:${matrix.test}-apache`;
  const imageIndex = result.args.indexOf(image);
  expect(imageIndex).toBeGreaterThan(0);
  expect(result.args).toContain('--rm');
  const userIndex = result.args.indexOf('--user');
  expect(userIndex).toBeGreaterThan(0);
  expect(result.args[userIndex + 1]).toMatch(/^\d+:\d+$/);
  if (process.getuid && process.getgid) {
    expect(result.args[userIndex + 1]).toBe(`${process.getuid()}:${process.getgid()}`);
  }
  expect(result.args).toContain('HOME=/tmp/ssdev-home');
  expect(result.args).toContain('COMPOSER_HOME=/tmp/ssdev-composer');
  expect(result.args).toContain(`${root}:/workspace/module`);
  expect(result.args[imageIndex + 1]).toBe('sh');
  expect(result.args[imageIndex + 2]).toBe('-ec');
  expect(result.args[imageIndex + 3]).toContain('mkdir -p "$HOME" "$COMPOSER_HOME"');
  expect(result.args[imageIndex + 3]).toContain('composer install --no-interaction --prefer-dist');
  expect(result.args[imageIndex + 3]).toContain('composer "$@"');
  expect(result.args.slice(imageIndex + 4)).toEqual(['sh', 'test', '--filter', 'ModuleConfigTest']);
});

test('lints PHP files with the configured test image without installing Composer dependencies', () => {
  const result = runWrapper(['lint']);

  expect(result.status).toBe(0);
  const image = `ghcr.io/syntro-opensource/ssdev-host:${matrix.test}-apache`;
  const imageIndex = result.args.indexOf(image);
  expect(imageIndex).toBeGreaterThan(0);
  const script = result.args[imageIndex + 3];
  expect(script).toContain('find php -name "*.php" -print0 | xargs -0 -n1 php -l');
  expect(script).not.toContain('composer install');
  expect(result.args.slice(imageIndex + 4)).toEqual(['sh']);
});

test('propagates PHP lint failures through the wrapper exit status', () => {
  const result = runWrapper(['lint'], { SSDEV_TEST_DOCKER_STATUS: '255' });

  expect(result.status).toBe(255);
});
