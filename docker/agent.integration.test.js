/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawnSync, execFile } = require('child_process');
const { promisify } = require('util');
const agentProjectName = require('./agentProjectName');

const cli = path.join(__dirname, '..', 'cli.js');
const integration = process.env.SSDEV_DOCKER_INTEGRATION === '1' ? test : test.skip;
const execFileAsync = promisify(execFile);

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180000 });
}

function ssdev(directory, ...args) {
  const result = run(process.execPath, [cli, ...args], directory);
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
  return result.stdout.trim();
}

function databaseId(directory) {
  const result = run('docker', ['ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
    '--filter', 'label=com.docker.compose.service=database', '--format', '{{.ID}}'], directory);
  if (result.status !== 0 || !result.stdout.trim()) throw new Error('Database container not found');
  return result.stdout.trim();
}

function query(directory, sql) {
  return run('docker', ['exec', '-e', 'MYSQL_PWD=silverstripe', databaseId(directory), 'mysql', '-N', '-uroot', 'ss_default', '-e', sql], directory);
}

async function waitForDatabase(directory, attempt = 0) {
  if (query(directory, 'SELECT 1').status === 0) return;
  if (attempt >= 90) throw new Error('Database did not become ready');
  await new Promise((resolve) => { setTimeout(resolve, 1000); });
  await waitForDatabase(directory, attempt + 1);
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve(); });
    socket.setTimeout(5000, () => socket.destroy(new Error('Connection timed out')));
    socket.on('error', reject);
  });
}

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
  const directories = ['first', 'second'].map((name) => path.join(root, name, 'website'));
  directories.forEach((directory) => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ ssdev: { 'ports-host': ['80:80'], 'ports-db': ['3306:3306'] } }));
  });
  try {
    const starts = await Promise.all(directories.map((directory) => execFileAsync(process.execPath, [cli, 'up', '--agent'], {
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
    const seed = run('docker', ['run', '--rm', '--entrypoint', 'sh', '-v', `${volume}:/app`,
      'syntrocontainer/silverstripe-dev:8.4-apache', '-c',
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
