/* eslint-env jest */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const agentProjectName = require('./docker/agentProjectName');

const cli = path.join(__dirname, 'cli.js');

function fixture(dockerSource) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-status-cli-'));
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  const source = typeof dockerSource === 'function' ? dockerSource(directory) : dockerSource;
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node\n${source}`, { mode: 0o755 });
  return {
    directory,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  };
}

function run(args, context) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: context.directory,
    env: context.env,
    encoding: 'utf8',
  });
}

function runAsync(args, context, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: context.directory,
      env: context.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('CLI did not exit within the test bound'));
    }, timeout);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
}

function close(server) {
  return new Promise((resolve) => {
    server.close(resolve);
  });
}

function readyDockerSource(
  project,
  execSource = "console.log('ready'); process.exit(0);",
  hostPorts = {},
  states = {},
) {
  const hostState = states.host || 'running';
  const databaseState = states.database || 'running';
  return `
const args = process.argv.slice(2);
const directory = process.cwd();
const hostPorts = ${JSON.stringify(hostPorts)};
const hostState = ${JSON.stringify(hostState)};
const databaseState = ${JSON.stringify(databaseState)};
if (args[0] === 'ps') {
  if (args.some((argument) => argument.includes('com.syntro.ssdev.instance'))) {
    console.log('${project}\\thost\\t${project}\\t' + directory + '\\tuser\\tproject');
  } else if (args.some((argument) => argument.includes('{{.State}}'))) {
    console.log('host-id\\thost\\t' + hostState + '\\t' + directory);
    console.log('database-id\\tdatabase\\t' + databaseState + '\\t' + directory);
  } else {
    const filter = args.find((argument) => argument.startsWith('label=com.docker.compose.service='));
    const service = filter ? filter.slice('label=com.docker.compose.service='.length) : 'host';
    console.log(service + '-id\\t' + directory);
  }
} else if (args[0] === 'inspect') {
  if (args.includes('{{json .State}}')) console.log(JSON.stringify({ Status: hostState }) + '\\n' + JSON.stringify({ Status: databaseState }));
  else console.log(JSON.stringify(args.includes('host-id') ? hostPorts : {}));
} else if (args[0] === 'exec') { ${execSource} }
else process.exit(97);
`;
}

test('status --json emits one object and keeps absent diagnostics off stdout', () => {
  const context = fixture("if (process.argv[2] === 'ps') process.exit(0);");
  try {
    const result = run(['status', '--json'], context);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({ state: 'absent', ready: false });
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('status --json reports Docker errors on stderr with a failed exit', () => {
  const context = fixture("console.error('Cannot connect to the Docker daemon'); process.exit(1);");
  try {
    const result = run(['status', '--json'], context);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Cannot connect to the Docker daemon');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait rejects an invalid timeout before inspecting Docker', () => {
  const context = fixture('process.exit(99);');
  try {
    const result = run(['wait', '--timeout=-1'], context);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('non-negative number');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait bounds a hanging Docker check by its deadline', () => {
  const context = fixture('setTimeout(() => process.exit(0), 5000);');
  try {
    const started = Date.now();
    const result = run(['wait', '--timeout', '0.2'], context);
    expect(result.status).toBe(2);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.stderr).toContain('Timed out');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('status --json propagates unexpected Docker exec failures', () => {
  const context = fixture((directory) => readyDockerSource(
    agentProjectName(directory),
    "console.error('failed to connect to the docker API: connection refused'); process.exit(1);",
  ));
  try {
    const result = run(['status', '--json'], context);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('failed to connect to the docker API');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait succeeds and status prefers stored instance settings', () => {
  const context = fixture((directory) => readyDockerSource(agentProjectName(directory)));
  try {
    const waiting = run(['wait', '--timeout', '1'], context);
    expect(waiting.status).toBe(0);
    expect(waiting.stdout).toBe('');
    expect(waiting.stderr).toBe('');
    const immediate = run(['wait', '--timeout', '0'], context);
    expect(immediate.status).toBe(0);

    const result = run(['status', '--json', '--mode', 'module'], context);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      state: 'running', mode: 'project', agentMode: false, ready: true,
    });
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait exits after a continuously streaming HTTP response', async () => {
  let response;
  let interval;
  const server = http.createServer((request, outgoing) => {
    response = outgoing;
    outgoing.writeHead(200, { 'Content-Type': 'text/plain' });
    outgoing.write('chunk');
    outgoing.on('error', () => clearInterval(interval));
    interval = setInterval(() => {
      if (!outgoing.destroyed && outgoing.writable) outgoing.write('chunk');
    }, 10);
  });
  await listen(server);
  const { port } = server.address();
  const context = fixture((directory) => readyDockerSource(
    agentProjectName(directory),
    undefined,
    { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
  ));
  try {
    const started = Date.now();
    const result = await runAsync(['wait', '--timeout', '1'], context, 2000);
    expect(result.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
  } finally {
    clearInterval(interval);
    if (response) response.destroy();
    await close(server);
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test.each(['host', 'database'])('wait exits promptly for a failed %s service', (failed) => {
  const states = failed === 'host' ? { host: 'exited' } : { database: 'exited' };
  const context = fixture((directory) => readyDockerSource(
    agentProjectName(directory),
    undefined,
    {},
    states,
  ));
  try {
    const started = Date.now();
    const result = run(['wait', '--timeout', '10'], context);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(failed);
    expect(Date.now() - started).toBeLessThan(3000);
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait enforces its deadline for slow HTTP headers', async () => {
  const sockets = new Set();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    let interval;
    const stop = () => clearInterval(interval);
    socket.on('error', (error) => {
      stop();
      if (!['EPIPE', 'ECONNRESET'].includes(error.code)) throw error;
    });
    socket.on('close', () => {
      sockets.delete(socket);
      stop();
    });
    socket.write('HTTP/1.1 200 OK\r\n');
    interval = setInterval(() => {
      if (!socket.destroyed && socket.writable) socket.write('X-Slow: yes\r\n');
    }, 10);
  });
  await listen(server);
  const { port } = server.address();
  const context = fixture((directory) => readyDockerSource(
    agentProjectName(directory),
    undefined,
    { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
  ));
  try {
    const started = Date.now();
    const result = await runAsync(['wait', '--timeout', '0.5'], context, 2000);
    expect(result.status).toBe(2);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(connections).toBeGreaterThan(0);
    expect(result.stderr).toContain('Timed out');
    expect(result.stderr).toContain('webserver');
  } finally {
    sockets.forEach((socket) => socket.destroy());
    await close(server);
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});
