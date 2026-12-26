/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawnSync, execFile } = require('child_process');
const { promisify } = require('util');
const YAML = require('yaml');
const agentProjectName = require('./agentProjectName');
const { hostImage, agentBaseImage, imageArgs } = require('./integrationTestImages');

const cli = path.join(__dirname, '..', 'cli.js');
// These scenarios create real Docker resources and run only when explicitly enabled.
const integration = process.env.SSDEV_DOCKER_INTEGRATION === '1' ? test : test.skip;
const execFileAsync = promisify(execFile);

// Run a subprocess in the worktree being tested, with a bounded execution time.
function run(command, args, cwd, options = {}) {
  const cliArgs = command === process.execPath && args[0] === cli
    ? [cli, ...imageArgs, ...args.slice(1)]
    : args;
  return spawnSync(command, cliArgs, {
    cwd, encoding: 'utf8', timeout: 180000, ...options,
  });
}

// Invoke the real CLI and fail immediately with its output on an unexpected error.
function ssdev(directory, ...args) {
  const result = run(process.execPath, [cli, ...args], directory);
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
  return result.stdout.trim();
}

// Locate the database belonging to this worktree by its Compose labels.
function databaseId(directory) {
  const result = run('docker', ['ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
    '--filter', 'label=com.docker.compose.service=database', '--format', '{{.ID}}'], directory);
  if (result.status !== 0 || !result.stdout.trim()) throw new Error('Database container not found');
  return result.stdout.trim();
}

// Run SQL inside that database container without relying on a host MySQL client.
function query(directory, sql) {
  return run('docker', ['exec', '-e', 'MYSQL_PWD=silverstripe', databaseId(directory), 'mysql', '-N', '-uroot', 'ss_default', '-e', sql], directory);
}

// Container startup can complete before MySQL is ready to accept queries.
async function waitForDatabase(directory, attempt = 0) {
  if (query(directory, 'SELECT 1').status === 0) return;
  if (attempt >= 90) throw new Error('Database did not become ready');
  await new Promise((resolve) => { setTimeout(resolve, 1000); });
  await waitForDatabase(directory, attempt + 1);
}

// Verify a reported host port accepts a TCP connection.
function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve(); });
    socket.setTimeout(5000, () => socket.destroy(new Error('Connection timed out')));
    socket.on('error', reject);
  });
}

// Find candidate ports; closing the sockets means they are not reserved for Docker.
async function availablePorts() {
  const servers = [net.createServer(), net.createServer()];
  try {
    await Promise.all(servers.map((server) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    })));
    return servers.map((server) => server.address().port);
  } finally {
    servers.forEach((server) => server.close());
  }
}

integration('real Docker isolates same-named worktrees and preserves agent database data', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-docker-')));
  // Identical basenames expose collisions that would be hidden by unique directory names.
  const directories = ['first', 'second'].map((name) => path.join(root, name, 'website'));
  directories.forEach((directory) => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ ssdev: { 'ports-host': ['80:80'], 'ports-db': ['3306:3306'] } }));
  });
  try {
    const starts = await Promise.all(directories.map((directory) => execFileAsync(process.execPath, [cli, ...imageArgs, 'up', '--agent'], {
      cwd: directory, timeout: 180000,
    })));
    const urls = directories.map((directory, index) => {
      const output = starts[index].stdout;
      const url = ssdev(directory, 'url');
      expect(output).toContain(url);
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      return url;
    });
    expect(urls[0]).not.toBe(urls[1]);
    const databasePorts = await Promise.all(directories.map(async (directory, index) => {
      const ports = ssdev(directory, 'ports');
      const web = Number(new URL(urls[index]).port);
      const database = Number(ports.match(/database: 127\.0\.0\.1:(\d+)/)[1]);
      expect(ports).toContain(`host: 127.0.0.1:${web}`);
      await connect(web);
      await connect(database);
      await waitForDatabase(directory);
      expect(query(directory, `CREATE TABLE marker (value INT); INSERT INTO marker VALUES (${index + 1})`).status).toBe(0);
      return database;
    }));
    expect(databasePorts[0]).not.toBe(databasePorts[1]);
    // Restart one instance and verify both databases retain their own marker values.
    const switching = run(process.execPath, [cli, 'up'], directories[0]);
    expect(switching.status).not.toBe(0);
    expect(switching.stderr).toContain('ssdev down');
    ssdev(directories[0], 'down');
    expect(ssdev(directories[1], 'url')).toBe(urls[1]);
    ssdev(directories[0], 'up', '--agent');
    await waitForDatabase(directories[0]);
    expect(query(directories[0], 'SELECT value FROM marker').stdout.trim()).toBe('1');
    expect(query(directories[1], 'SELECT value FROM marker').stdout.trim()).toBe('2');
  } finally {
    directories.forEach((directory) => run(process.execPath, [cli, 'down', '--volumes'], directory));
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 300000);

integration('real Docker preserves user-mode custom ports and database data', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-user-')));
  const [webPort, dbPort] = await availablePorts();
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: { 'ports-host': [`${webPort}:80`], 'ports-db': [`${dbPort}:3306`] },
  }));
  try {
    const output = ssdev(directory, 'up');
    expect(output).toContain(`http://localhost:${webPort}`);
    expect(ssdev(directory, 'url')).toBe(`http://localhost:${webPort}`);
    const ports = ssdev(directory, 'ports');
    expect(ports).toContain(`0.0.0.0:${webPort}`);
    expect(ports).toContain(`0.0.0.0:${dbPort}`);
    await connect(webPort);
    await connect(dbPort);
    await waitForDatabase(directory);
    expect(query(directory, 'CREATE TABLE marker (value INT); INSERT INTO marker VALUES (42)').status).toBe(0);
    expect(ssdev(directory, 'exec', '--', 'true')).toBe('');
    const switching = run(process.execPath, [cli, 'up', '--agent'], directory);
    expect(switching.status).not.toBe(0);
    expect(switching.stderr).toContain('ssdev down');
    expect(ssdev(directory, 'url')).toBe(`http://localhost:${webPort}`);
    ssdev(directory, 'down');
    const missing = run(process.execPath, [cli, 'url'], directory);
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('No running ssdev instance');
    ssdev(directory, 'up');
    await waitForDatabase(directory);
    expect(query(directory, 'SELECT value FROM marker').stdout.trim()).toBe('42');
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('real Docker selects an existing agent instance in module mode', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-module-agent-')));
  const volume = `${agentProjectName(directory)}_module_data`;
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ ssdev: { mode: 'module' } }));
  fs.writeFileSync(path.join(directory, 'composer.json'), JSON.stringify({ name: 'ssdev/test-module' }));
  try {
    // Seed an initialized volume so this scenario tests instance selection, not provisioning.
    const seed = run('docker', ['run', '--rm', '--user', '0:0', '--entrypoint', 'sh', '-v', `${volume}:/app`,
      hostImage, '-c',
      'mkdir -p /app/vendor && touch /app/vendor/autoload.php /app/.ssdev-initialized && printf "{}" > /app/composer.json'], directory);
    expect(seed.status).toBe(0);
    ssdev(directory, 'up', '--agent');
    const url = ssdev(directory, 'url');
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(ssdev(directory, 'ports')).toMatch(/database: 127\.0\.0\.1:\d+/);
    expect(ssdev(directory, 'exec', '--', 'true')).toBe('');
    ssdev(directory, 'down');
    ssdev(directory, 'up', '--agent');
    expect(ssdev(directory, 'url')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    run('docker', ['volume', 'rm', volume], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('down ignores an unrelated Compose database in the same directory', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-unrelated-')));
  const name = `${agentProjectName(directory)}-unrelated`;
  try {
    // The shared working-directory and service labels alone must not imply ownership.
    const start = run('docker', ['run', '-d', '--name', name,
      '--label', 'com.docker.compose.project=tools', '--label', 'com.docker.compose.service=database',
      '--label', 'com.docker.compose.oneoff=False', '--label', `com.docker.compose.project.working_dir=${directory}`,
      '--entrypoint', 'tail', hostImage, '-f', '/dev/null'], directory);
    expect(start.status).toBe(0);
    const down = run(process.execPath, [cli, 'down'], directory);
    expect(down.status).not.toBe(0);
    expect(down.stderr).toContain('No ssdev instance');
    expect(run('docker', ['inspect', '--format', '{{.State.Running}}', name], directory).stdout.trim()).toBe('true');
  } finally {
    run('docker', ['rm', '-f', name], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('simultaneous user and agent starts leave one manageable instance', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-race-')));
  const [webPort, dbPort] = await availablePorts();
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: { 'ports-host': [`${webPort}:80`], 'ports-db': [`${dbPort}:3306`] },
  }));
  try {
    // Competing starts must not leave two instances that the CLI cannot manage.
    const results = await Promise.allSettled([
      execFileAsync(process.execPath, [cli, ...imageArgs, 'up'], { cwd: directory, timeout: 180000 }),
      execFileAsync(process.execPath, [cli, ...imageArgs, 'up', '--agent'], { cwd: directory, timeout: 180000 }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((result) => result.status === 'rejected');
    expect(failure.reason.stderr).toContain('ssdev down');
    expect(ssdev(directory, 'url')).toMatch(/^http:\/\//);
    ssdev(directory, 'down', '--volumes');
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration.each(['agent', 'user'])('down removes stopped %s containers and volumes', async (mode) => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ssdev-stopped-${mode}-`)));
  const [webPort, dbPort] = await availablePorts();
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: { 'ports-host': [`${webPort}:80`], 'ports-db': [`${dbPort}:3306`] },
  }));
  try {
    if (mode === 'agent') {
      ssdev(directory, 'up', '--agent');
    } else {
      // Reproduce a legacy user instance that predates ssdev's ownership labels.
      const legacy = YAML.parse(ssdev(directory, 'print'));
      delete legacy.services.host.labels['com.syntro.ssdev.instance'];
      delete legacy.services.database.labels['com.syntro.ssdev.instance'];
      const composeFile = path.join(directory, 'legacy.yml');
      fs.writeFileSync(composeFile, YAML.stringify(legacy));
      const start = run('docker', ['compose', '--project-directory', directory, '-f', composeFile, 'up', '-d', 'host'], directory);
      expect(start.status).toBe(0);
    }
    // Stop containers outside ssdev, then check down still finds and removes their resources.
    const ids = run('docker', ['ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
      '--format', '{{.ID}}'], directory).stdout.trim().split('\n');
    const volume = run('docker', ['inspect', '--format', '{{range .Mounts}}{{if eq .Destination "/var/lib/mysql"}}{{.Name}}{{end}}{{end}}', databaseId(directory)], directory).stdout.trim();
    expect(run('docker', ['stop', ...ids], directory).status).toBe(0);
    expect(run(process.execPath, [cli, 'url'], directory).status).not.toBe(0);
    ssdev(directory, 'down', '--volumes');
    expect(run('docker', ['volume', 'inspect', volume], directory).status).not.toBe(0);
    expect(run('docker', ['inspect', ids[0]], directory).status).not.toBe(0);
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('reports user-mode nonstandard container targets', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-targets-')));
  const [webPort, dbPort] = await availablePorts();
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: { 'ports-host': [`${webPort}:8080`], 'ports-db': [`${dbPort}:3307`] },
  }));
  try {
    expect(ssdev(directory, 'up')).toContain(`http://localhost:${webPort}`);
    expect(ssdev(directory, 'url')).toBe(`http://localhost:${webPort}`);
    const ports = ssdev(directory, 'ports');
    expect(ports).toContain(`0.0.0.0:${webPort} -> 8080/tcp`);
    expect(ports).toContain(`0.0.0.0:${dbPort} -> 3307/tcp`);
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('reports an unpublished database alongside the web address', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-internal-db-')));
  const [webPort] = await availablePorts();
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: { 'ports-host': [`${webPort}:80`], 'ports-db': [] },
  }));
  try {
    expect(ssdev(directory, 'up')).toContain(`http://localhost:${webPort}`);
    expect(ssdev(directory, 'url')).toBe(`http://localhost:${webPort}`);
    const ports = ssdev(directory, 'ports');
    expect(ports).toContain(`host: 0.0.0.0:${webPort}`);
    expect(ports).toContain('database: not published');
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('starts a proxy-only web service without a direct URL', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-proxy-web-')));
  const [, dbPort] = await availablePorts();
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: { 'ports-host': [], 'ports-db': [`${dbPort}:3306`] },
  }));
  try {
    expect(ssdev(directory, 'up')).toContain('Web service has no published TCP port');
    const ports = ssdev(directory, 'ports');
    expect(ports).toContain('host: not published');
    expect(ports).toContain(`database: 0.0.0.0:${dbPort}`);
    const url = run(process.execPath, [cli, 'url'], directory);
    expect(url.status).not.toBe(0);
    expect(url.stdout).toBe('');
    expect(url.stderr).toContain('No published TCP port found for the host service');
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 300000);

integration('real Docker updates module dependencies as the non-root agent', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-update-')));
  const volume = `${agentProjectName(directory)}_module_data`;
  const fixture = path.join(directory, 'fixture');
  const bin = path.join(fixture, 'bin');
  fs.mkdirSync(path.join(directory, 'development', 'app'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    ssdev: {
      mode: 'module',
      recipe: 'example/recipe:^1',
      'module-deps': { 'example/dependency': '^1' },
      'module-app': 'development/app',
    },
  }));
  fs.writeFileSync(path.join(directory, 'composer.json'), JSON.stringify({ name: 'ssdev/test-module' }));
  fs.writeFileSync(path.join(directory, 'docker-compose.yml'), YAML.stringify({
    services: {
      agent: {
        image: agentBaseImage,
        entrypoint: ['/bin/sh'],
        volumes: [{
          type: 'bind', source: fixture, target: '/fixture', read_only: true,
        }],
      },
    },
  }));
  fs.writeFileSync(path.join(bin, 'composer'), `#!/bin/sh
set -eu
case "$1" in
  update)
    if grep -q '\\^fail' "$COMPOSER"; then exit 42; fi
    constraint=$(php -r '$j=json_decode(file_get_contents(getenv("COMPOSER")), true); echo $j["require-dev"]["example/dependency"] ?? "";')
    mkdir -p vendor/example/dependency vendor/bin
    printf '%s\\n' "$constraint" > vendor/example/dependency/constraint.txt
    printf '<?php // %s\\n' "$constraint" > vendor/autoload.php
    printf '#!/bin/sh\\necho updated-tool\\n' > vendor/bin/ssdev-updated-tool
    chmod +x vendor/bin/ssdev-updated-tool
    ;;
  vendor-expose) : ;;
  *) exit 82 ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(directory, 'pi'), `#!/bin/sh
set -eu
export PATH="/fixture/bin:$PATH"
test "$(id -u)" -ne 0
id -G | tr ' ' '\\n' | grep -qx 33
set_dependency() {
  php -r '$p=json_decode(file_get_contents("package.json"), true); $p["ssdev"]["module-deps"]["example/dependency"]=$argv[1]; file_put_contents("package.json", json_encode($p, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));' "$1"
}
assert_constraint() {
  php -r '$j=json_decode(file_get_contents("/var/www/html/composer.json"), true); $a=file_get_contents("/var/www/html/vendor/autoload.php"); if (($j["require-dev"]["example/dependency"] ?? "") !== $argv[1] || strpos($a, $argv[1]) === false) exit(1);' "$1"
}
ssdev update-module-deps
assert_constraint '^1'
test "$PWD" = /workspace/module
test "$SSDEV_MODE" = module
test "$SSDEV_PROJECT_DIR" = /workspace/module
test "$SSDEV_APP_DIR" = /var/www/html
test "$SSDEV_VENDOR_DIR" = /var/www/html/vendor
test "$SSDEV_BIN_DIR" = /var/www/html/vendor/bin
test "$SSDEV_APP_URL" = http://host
test "$(ssdev url)" = http://host
ssdev exec -- sh -c 'test "$PWD" = /var/www/html'
test "$PWD" = /workspace/module
ssdev run host -- sh -c 'test "$PWD" = /var/www/html'
test "$PWD" = /workspace/module
attempt=0
until response=$(curl -fsS "$SSDEV_APP_URL/ssdev-probe.txt" 2>/dev/null) && [ "$response" = ssdev-probe-content ]; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "application probe failed: $response" >&2
    exit 1
  fi
  sleep 1
done
test "$(command -v ssdev-updated-tool)" = /var/www/html/vendor/bin/ssdev-updated-tool
test "$(ssdev-updated-tool)" = updated-tool
set_dependency '^fail'
if ssdev-update-module-deps; then
  echo 'failing dependency update unexpectedly succeeded' >&2
  exit 1
fi
assert_constraint '^1'
set_dependency '^2'
ssdev-update-module-deps
assert_constraint '^2'
test -L /var/www/html/dev-app
test "$(readlink /var/www/html/dev-app)" = /workspace/module/development/app
`, { mode: 0o755 });
  try {
    const seed = run('docker', ['run', '--rm', '--user', '0:0', '--entrypoint', 'sh', '-v', `${volume}:/app`,
      hostImage, '-c',
      'mkdir -p /app/vendor && touch /app/vendor/autoload.php /app/.ssdev-initialized && printf "{}" > /app/composer.json && printf "{}" > /app/.ssdev-base-composer.json && ln -s /workspace/module/development/app /app/dev-app && printf /workspace/module/development/app > /app/.ssdev-dev-app && printf ssdev-probe-content > /app/ssdev-probe.txt'], directory);
    expect(seed.status).toBe(0);
    const result = run(process.execPath, [cli, 'agent', 'pi'], directory);
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    const host = run('docker', ['ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
      '--filter', 'label=com.docker.compose.service=host', '--format', '{{.ID}}'], directory);
    expect(host.status).toBe(0);
    const hostId = host.stdout.trim();
    const check = run('docker', ['exec', hostId, 'php', '-r',
      '$j=json_decode(file_get_contents("/var/www/html/composer.json"), true); $a=file_get_contents("/var/www/html/vendor/autoload.php"); $d=file_get_contents("/var/www/html/vendor/example/dependency/constraint.txt"); if (($j["require-dev"]["example/dependency"] ?? "") !== "^2" || strpos($a, "^2") === false || trim($d) !== "^2") exit(1);'], directory);
    expect(check.status).toBe(0);
    expect(run('docker', ['exec', hostId, 'sh', '-c',
      'test -L /var/www/html/dev-app && test "$(readlink /var/www/html/dev-app)" = /workspace/module/development/app'], directory).status).toBe(0);
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    run('docker', ['volume', 'rm', volume], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 600000);

integration('real Docker provisions a fresh module with Composer and updates it as the agent', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-fresh-')));
  const volume = `${agentProjectName(directory)}_module_data`;
  const fixture = path.join(directory, 'fixture');
  const bin = path.join(fixture, 'bin');
  const recipe = path.join(fixture, 'recipe');
  const dependencyV1 = path.join(fixture, 'dependency-v1');
  const dependencyV2 = path.join(fixture, 'dependency-v2');
  [bin, recipe, dependencyV1, dependencyV2, path.join(directory, 'development', 'app')]
    .forEach((folder) => fs.mkdirSync(folder, { recursive: true }));
  const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  writeJson(path.join(directory, 'package.json'), {
    ssdev: {
      mode: 'module',
      recipe: 'example/recipe:^1',
      'module-deps': { 'example/dependency': '^1' },
      'module-app': 'development/app',
    },
  });
  writeJson(path.join(directory, 'composer.json'), { name: 'ssdev/test-module' });
  writeJson(path.join(recipe, 'composer.json'), {
    name: 'example/recipe',
    version: '1.0.0',
    description: 'Offline ssdev integration fixture',
    require: { php: '>=8.1' },
    repositories: [
      {
        type: 'path', url: '/fixture/dependency-v1', canonical: false, options: { symlink: true },
      },
      {
        type: 'path', url: '/fixture/dependency-v2', canonical: false, options: { symlink: true },
      },
      { packagist: false },
    ],
  });
  fs.mkdirSync(path.join(recipe, '.recipe-hidden'));
  fs.writeFileSync(path.join(recipe, '.recipe-hidden', 'file'), 'hidden recipe file');
  [dependencyV1, dependencyV2].forEach((dependency, index) => {
    const version = index === 0 ? '1.0.0' : '2.0.0';
    writeJson(path.join(dependency, 'composer.json'), {
      name: 'example/dependency',
      version,
      autoload: { 'psr-4': { 'Example\\Dependency\\': 'src/' } },
    });
    fs.mkdirSync(path.join(dependency, 'src'));
    fs.writeFileSync(path.join(dependency, 'src', 'Dependency.php'), `<?php
namespace Example\\Dependency;
class Dependency { public const VERSION = '${version}'; }
`);
  });
  const environment = {
    HOME: '/fixture/home',
    COMPOSER_CACHE_DIR: '/tmp/ssdev-composer-cache',
    COMPOSER_DISABLE_NETWORK: '1',
  };
  const hostEnvironment = {
    ...environment,
    PATH: '/fixture/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  };
  const fixtureVolume = {
    type: 'bind', source: fixture, target: '/fixture', read_only: true,
  };
  fs.writeFileSync(path.join(directory, 'docker-compose.yml'), YAML.stringify({
    services: {
      host: { environment: hostEnvironment, volumes: [fixtureVolume] },
      agent: {
        image: agentBaseImage,
        entrypoint: ['/bin/sh'],
        environment,
        volumes: [fixtureVolume],
        ...(typeof process.getuid === 'function'
          ? { user: `${process.getuid()}:${process.getgid()}` } : {}),
      },
    },
  }));
  fs.writeFileSync(path.join(bin, 'composer'), [
    '#!/bin/sh',
    'set -eu',
    'if [ "$1" = vendor-expose ]; then exit 0; fi',
    'real=/usr/bin/composer',
    'if [ -x /usr/local/bin/composer ]; then real=/usr/local/bin/composer; fi',
    'if [ "$1" = create-project ]; then',
    '  exec "$real" create-project --no-install --no-interaction \\',
    '    --repository=\'{"type":"path","url":"/fixture/recipe","options":{"symlink":false}}\' \\',
    '    --repository=\'{"packagist":false}\' "$4" "$5"',
    'fi',
    'exec "$real" "$@"',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(directory, 'pi'), `#!/bin/sh
set -eu
export PATH="/fixture/bin:$PATH"
test "$(id -u)" -ne 0
id -G | tr ' ' '\\n' | grep -qx 33
test "$SS_DEFAULT_ADMIN_USERNAME" = admin
test "$SS_DEFAULT_ADMIN_PASSWORD" = admin
test "$SS_DATABASE_SERVER" = database
test "$SS_DATABASE_NAME" = ss_default
test "$SS_DATABASE_USERNAME" = root
test "$SS_DATABASE_PASSWORD" = silverstripe
test "$SS_ENVIRONMENT_TYPE" = dev
test "$TZ" = Europe/Zurich
test -f /var/www/html/.recipe-hidden/file
assert_dependency() {
  php -r '$j=json_decode(file_get_contents("/var/www/html/vendor/example/dependency/composer.json"), true); if (($j["version"] ?? "") !== $argv[1] || !is_file("/var/www/html/vendor/autoload.php")) exit(1); require "/var/www/html/vendor/autoload.php"; if (!class_exists("Example\\\\Dependency\\\\Dependency")) exit(1);' "$1"
}
assert_assets() {
  test "$(stat -c '%a' /var/www/html/public/assets/existing)" = 755
  test "$(stat -c '%a' /var/www/html/public/assets/existing/upload.txt)" = 644
}
set_dependency() {
  php -r '$p=json_decode(file_get_contents("package.json"), true); $p["ssdev"]["module-deps"]["example/dependency"]=$argv[1]; file_put_contents("package.json", json_encode($p, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));' "$1"
}
assert_dependency 1.0.0
assert_assets
set_dependency '^fail'
if ssdev-update-module-deps; then
  echo 'failing dependency update unexpectedly succeeded' >&2
  exit 1
fi
assert_dependency 1.0.0
assert_assets
set_dependency '^2'
ssdev-update-module-deps
assert_dependency 2.0.0
assert_assets
test -L /var/www/html/dev-app
test "$(readlink /var/www/html/dev-app)" = /workspace/module/development/app
`, { mode: 0o755 });
  try {
    const up = run(process.execPath, [cli, 'up', '--agent'], directory);
    expect({ status: up.status, stdout: up.stdout, stderr: up.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    const host = run('docker', ['ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
      '--filter', 'label=com.docker.compose.service=host', '--format', '{{.ID}}'], directory);
    expect(host.status).toBe(0);
    const hostId = host.stdout.trim();
    expect(hostId).not.toBe('');
    const seed = run('docker', ['exec', hostId, 'sh', '-c',
      'mkdir -p /var/www/html/public/assets/existing && printf keep > /var/www/html/public/assets/existing/upload.txt && chmod 755 /var/www/html/public/assets/existing && chmod g-s /var/www/html/public/assets/existing && chmod 644 /var/www/html/public/assets/existing/upload.txt'], directory);
    expect(seed.status).toBe(0);
    const result = run(process.execPath, [cli, 'agent', 'pi'], directory);
    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    const check = run('docker', ['exec', hostId, 'php', '-r',
      '$j=json_decode(file_get_contents("/var/www/html/vendor/example/dependency/composer.json"), true); require "/var/www/html/vendor/autoload.php"; if (($j["version"] ?? "") !== "2.0.0" || !class_exists("Example\\\\Dependency\\\\Dependency")) exit(1);'], directory);
    expect(check.status).toBe(0);
    expect(run('docker', ['exec', hostId, 'sh', '-c',
      'test -L /var/www/html/dev-app && test "$(readlink /var/www/html/dev-app)" = /workspace/module/development/app && test "$(stat -c \'%a\' /var/www/html/public/assets/existing/upload.txt)" = 644'], directory).status).toBe(0);
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory);
    run('docker', ['volume', 'rm', volume], directory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 600000);

integration('real Docker delivers the generated context through the agent entrypoint', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-context-')));
  const bin = path.join(directory, 'bin');
  const out = path.join(directory, 'out');
  fs.mkdirSync(bin);
  fs.mkdirSync(out);
  fs.chmodSync(out, 0o777); // Container user differs from the host user outside Linux.
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ ssdev: {} }));
  // Project instruction and native-skill fixtures: they must survive delivery
  // and their contents must never be embedded in the generated context.
  fs.writeFileSync(path.join(directory, 'AGENTS.md'), 'PROJECT-INSTRUCTIONS-MARKER\n');
  fs.mkdirSync(path.join(directory, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(directory, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER\n');
  fs.mkdirSync(path.join(directory, '.github', 'skills', 'marker'), { recursive: true });
  fs.writeFileSync(path.join(directory, '.github', 'skills', 'marker', 'SKILL.md'), 'NATIVE-SKILL-MARKER\n');
  // Pi exposes no offline instruction listing, so a fixture pi verifies the
  // injected --append-system-prompt files; Copilot and OpenCode report their
  // loaded sources through their own packaged CLIs below.
  fs.writeFileSync(path.join(bin, 'pi'), `#!/usr/bin/env bash
set -eu
test "$1" = --append-system-prompt
grep -q 'SSDEV_MODE=project' "$2"
grep -q 'SSDEV_APP_URL=http://host' "$2"
test "$3" = --append-system-prompt
test "$4" = /var/www/html/.pi/APPEND_SYSTEM.md
grep -q NATIVE-SKILL-MARKER /var/www/html/.github/skills/marker/SKILL.md
! grep -q 'MARKER' "$2"
printf 'ok\\n' > /fixture-out/result
`, { mode: 0o755 });
  fs.writeFileSync(path.join(directory, 'docker-compose.yml'), YAML.stringify({
    services: {
      agent: {
        volumes: [{
          type: 'bind', source: path.join(bin, 'pi'), target: '/usr/local/bin/pi', read_only: true,
        }, {
          type: 'bind', source: out, target: '/fixture-out',
        }],
      },
    },
  }));
  // Project mode mounts ${PWD}; compose interpolates it from the environment.
  const env = { ...process.env, PWD: directory };
  try {
    const result = run(process.execPath, [cli, 'agent', 'pi'], directory, { env });
    expect({ status: result.status, output: result.stdout + result.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    expect(fs.readFileSync(path.join(out, 'result'), 'utf8').trim()).toBe('ok');
    // Fresh containers per launch; the packaged CLIs keep project sources and
    // add the ssdev context alongside them.
    const copilotRun = run(
      process.execPath,
      [cli, 'agent', 'copilot', '--', 'instruction', 'list'],
      directory,
      { env },
    );
    expect({ status: copilotRun.status, output: copilotRun.stdout + copilotRun.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    const copilot = copilotRun.stdout;
    expect(copilot).toContain('/tmp/ssdev/agent-context/copilot/ssdev.instructions.md');
    expect(copilot).toContain('AGENTS.md');
    const opencodeRun = run(
      process.execPath,
      [cli, 'agent', 'opencode', '--', 'debug', 'config'],
      directory,
      { env },
    );
    expect({ status: opencodeRun.status, output: opencodeRun.stdout + opencodeRun.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    expect(opencodeRun.stdout).toContain('/tmp/ssdev/agent-context/opencode/ssdev-development.md');
    // Module mode through the same real pipeline: the compose override
    // relabels the effective mode without requiring module provisioning.
    fs.writeFileSync(path.join(bin, 'pi-module'), `#!/usr/bin/env bash
set -eu
test "$1" = --append-system-prompt
grep -q 'SSDEV_MODE=module' "$2"
grep -q 'SSDEV_PROJECT_DIR=/workspace/module' "$2"
printf 'ok\\n' > /fixture-out/module
`, { mode: 0o755 });
    const moduleDir = path.join(directory, 'module-checkout');
    fs.mkdirSync(moduleDir);
    fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ ssdev: {} }));
    fs.writeFileSync(path.join(moduleDir, 'docker-compose.yml'), YAML.stringify({
      services: {
        agent: {
          environment: { SSDEV_MODE: 'module', SSDEV_PROJECT_DIR: '/workspace/module' },
          volumes: [{
            type: 'bind', source: path.join(bin, 'pi-module'), target: '/usr/local/bin/pi', read_only: true,
          }, {
            type: 'bind', source: out, target: '/fixture-out',
          }],
        },
      },
    }));
    const moduleRun = run(
      process.execPath,
      [cli, 'agent', 'pi'],
      moduleDir,
      { env: { ...process.env, PWD: moduleDir } },
    );
    expect({ status: moduleRun.status, output: moduleRun.stdout + moduleRun.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    expect(fs.readFileSync(path.join(out, 'module'), 'utf8').trim()).toBe('ok');
    const moduleEnv = { ...process.env, PWD: moduleDir };
    const moduleCopilot = run(
      process.execPath,
      [cli, 'agent', 'copilot', '--', 'instruction', 'list'],
      moduleDir,
      { env: moduleEnv },
    );
    const moduleCopilotOutput = moduleCopilot.stdout + moduleCopilot.stderr;
    expect({ status: moduleCopilot.status, output: moduleCopilotOutput }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    expect(moduleCopilot.stdout).toContain('/tmp/ssdev/agent-context/copilot/ssdev.instructions.md');
    expect(run(
      process.execPath,
      [cli, 'agent', 'opencode', '--', 'debug', 'config'],
      moduleDir,
      { env: moduleEnv },
    ).stdout).toContain('/tmp/ssdev/agent-context/opencode/ssdev-development.md');
    // Repeated packaged starts in fresh containers keep exactly one source.
    const repeat = run(
      process.execPath,
      [cli, 'agent', 'copilot', '--', 'instruction', 'list'],
      directory,
      { env },
    );
    expect({ status: repeat.status, output: repeat.stdout + repeat.stderr }).toEqual(
      expect.objectContaining({ status: 0 }),
    );
    expect(repeat.stdout.split('/tmp/ssdev/agent-context/copilot/ssdev.instructions.md'))
      .toHaveLength(2);
  } finally {
    run(process.execPath, [cli, 'down', '--volumes'], directory, { env });
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 600000);
