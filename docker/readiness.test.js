/* eslint-env jest */
const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');

jest.mock('child_process', () => ({ execFile: jest.fn() }));

const {
  inspectEnvironment, waitForEnvironment, validateTimeout, terminalError,
  probeHttp, selectContainers, failedServices, lifecycleState, remainingTimeout,
} = require('./readiness');
const agentProjectName = require('./agentProjectName');

const directory = fs.realpathSync(process.cwd());
const project = agentProjectName(directory);

function callbackResult(callback, stdout = '', stderr = '') {
  callback(null, { stdout, stderr });
}

function callbackFailure(callback, stdout = '', stderr = '') {
  const error = new Error('probe failed');
  error.code = 1;
  callback(error, { stdout, stderr });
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

function silentServer() {
  const sockets = new Set();
  const state = { connections: 0 };
  const server = net.createServer((socket) => {
    state.connections += 1;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  return { server, sockets, state };
}

function mockEnvironment(options = {}) {
  const mode = options.mode || 'project';
  const agent = Boolean(options.agent);
  const hostState = options.hostState || 'running';
  const databaseState = options.databaseState || 'running';
  const hostPorts = options.hostPorts || {};
  const databasePorts = options.databasePorts || {};
  let databaseAttempts = 0;
  let webAttempts = 0;

  childProcess.execFile.mockImplementation((command, args, callback) => {
    if (args[0] === 'ps') {
      if (args.some((argument) => argument.includes('com.syntro.ssdev.instance'))) {
        callbackResult(callback, `${project}\thost\t${project}\t${directory}\t${agent ? 'agent' : 'user'}\t${options.legacyMode ? '' : mode}\n`);
      } else if (args.some((argument) => argument.includes('{{.State}}'))) {
        callbackResult(callback, `host-id\thost\t${hostState}\t${directory}\n`
          + `database-id\tdatabase\t${databaseState}\t${directory}\n`);
      } else {
        const filter = args.find((argument) => argument.startsWith('label=com.docker.compose.service='));
        const service = filter ? filter.slice('label=com.docker.compose.service='.length) : 'host';
        callbackResult(callback, `${service}-id\t${directory}\n`);
      }
      return;
    }
    if (args[0] === 'inspect') {
      if (args.includes('{{json .State}}')) {
        const hostHealth = options.health ? `,"Health":{"Status":"${options.health}"}` : '';
        callbackResult(callback, `{"Status":"${hostState}"${hostHealth}}\n`
          + `{"Status":"${databaseState}"}\n`);
      } else {
        const ids = args.filter((argument) => argument.endsWith('-id'));
        callbackResult(callback, JSON.stringify(ids.includes('host-id') ? hostPorts : databasePorts));
      }
      return;
    }
    if (args[0] === 'exec') {
      const probe = args[args.indexOf('-r') + 2];
      if (probe === 'provisioning') {
        if (options.provisioning === 'pending' || options.provisioning === 'incomplete') {
          callbackFailure(callback, options.provisioning);
        } else callbackResult(callback, 'ready');
      } else if (probe === 'database') {
        databaseAttempts += 1;
        if (databaseAttempts <= (options.databaseFailures || 0)) callbackFailure(callback, 'unavailable');
        else callbackResult(callback, 'ready');
      } else if (probe === 'http') {
        webAttempts += 1;
        if (webAttempts <= (options.webFailures || 0)) callbackFailure(callback, 'unavailable');
        else callbackResult(callback, 'ready');
      } else {
        callbackFailure(callback, '', `unexpected probe: ${args.join(' ')}`);
      }
      return;
    }
    callbackFailure(callback, '', `unexpected docker command: ${args.join(' ')}`);
  });
}

beforeEach(() => childProcess.execFile.mockReset());

test.each([
  ['project', false],
  ['project', true],
  ['module', false],
  ['module', true],
])('inspects ready %s mode with agentMode=%s', async (mode, agent) => {
  mockEnvironment({ mode, agent });

  const status = await inspectEnvironment();

  expect(status).toMatchObject({
    instance: project,
    state: 'running',
    mode,
    agentMode: agent,
    ready: true,
    url: null,
  });
  expect(status.checks).toEqual({
    containers: 'ready',
    health: 'ready',
    web: 'ready',
    database: 'ready',
    provisioning: mode === 'module' ? 'ready' : 'not-applicable',
  });
  expect(childProcess.execFile.mock.calls.every(([, args]) => ['ps', 'inspect', 'exec'].includes(args[0]))).toBe(true);
  expect(childProcess.execFile.mock.calls.some(([, args]) => args.includes('up') || args.includes('run'))).toBe(false);
});

test('invokes readiness probes as inline PHP source without host mounts', async () => {
  mockEnvironment({ mode: 'module' });

  await inspectEnvironment();

  const execCalls = childProcess.execFile.mock.calls.filter(([, args]) => args[0] === 'exec');
  expect(execCalls.length).toBeGreaterThan(0);
  execCalls.forEach(([, args]) => {
    expect(args.slice(0, 4)).toEqual(['exec', expect.any(String), 'php', '-r']);
    expect(args[4]).toContain('final class ReadinessProbe');
    expect(args[4]).toContain('ReadinessProbe::dispatch');
  });
});

test('uses the effective mode for legacy instances without a mode label', async () => {
  mockEnvironment({ legacyMode: true });

  const status = await inspectEnvironment({ mode: 'module' });

  expect(status.mode).toBe('module');
  expect(status.checks.provisioning).toBe('ready');
});

test('reports an absent environment as a successful query', async () => {
  childProcess.execFile.mockImplementation((command, args, callback) => callbackResult(callback));

  await expect(inspectEnvironment()).resolves.toMatchObject({
    instance: null,
    state: 'absent',
    ready: false,
    url: null,
    pending: ['environment'],
  });
});

test('distinguishes starting and stopped instances from readiness', async () => {
  mockEnvironment({ hostState: 'created', databaseState: 'created' });
  await expect(inspectEnvironment()).resolves.toMatchObject({ state: 'starting', ready: false });

  childProcess.execFile.mockReset();
  mockEnvironment({ hostState: 'exited', databaseState: 'exited' });
  await expect(inspectEnvironment()).resolves.toMatchObject({
    state: 'stopped', ready: false, url: null, failedServices: [],
  });
});

test.each([
  ['host', 'exited', 'running'],
  ['database', 'running', 'exited'],
])('detects a failed %s service while the other is running', async (failed, hostState, databaseState) => {
  mockEnvironment({ hostState, databaseState });

  const status = await inspectEnvironment();

  expect(status).toMatchObject({ state: 'failed', ready: false, failedServices: [failed] });
  expect(terminalError(status).message).toContain(failed);
  expect(childProcess.execFile.mock.calls.some(([, args]) => args[0] === 'exec')).toBe(false);
});

test('ignores stopped containers when active replacements or restarts exist', () => {
  const selected = selectContainers([
    ['old-host', 'host', 'exited'],
    ['new-host', 'host', 'running'],
    ['old-database', 'database', 'exited'],
    ['restarting-database', 'database', 'restarting'],
  ]);

  expect(selected.host[0]).toBe('new-host');
  expect(selected.database[0]).toBe('restarting-database');
  expect(failedServices(selected)).toEqual([]);
  expect(lifecycleState(selected)).toBe('starting');
});

test('reports unhealthy containers without changing lifecycle state', async () => {
  mockEnvironment({ health: 'unhealthy' });

  const status = await inspectEnvironment();

  expect(status).toMatchObject({ state: 'running', ready: false });
  expect(status.checks.health).toBe('unhealthy');
  expect(terminalError(status).message).toContain('unhealthy');
});

test('reports pending and incomplete module provisioning without provisioning', async () => {
  mockEnvironment({ mode: 'module', provisioning: 'pending' });
  const pending = await inspectEnvironment();
  expect(pending.checks.provisioning).toBe('pending');
  expect(pending.ready).toBe(false);

  childProcess.execFile.mockReset();
  mockEnvironment({ mode: 'module', provisioning: 'incomplete' });
  const incomplete = await inspectEnvironment();
  expect(incomplete.checks.provisioning).toBe('incomplete');
  expect(terminalError(incomplete).message).toContain('provisioning');
});

test('retries a delayed database probe on the next inspection', async () => {
  mockEnvironment({ databaseFailures: 1 });

  const first = await inspectEnvironment();
  const second = await inspectEnvironment();

  expect(first.checks.database).toBe('pending');
  expect(first.ready).toBe(false);
  expect(second.checks.database).toBe('ready');
  expect(second.ready).toBe(true);
});

test('uses dynamic published ports and accepts HTTP error responses', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(500, { 'Content-Type': 'text/plain' });
    response.end('application error');
  });
  await listen(server);
  const { port } = server.address();
  mockEnvironment({
    hostPorts: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
  });

  try {
    const status = await inspectEnvironment();
    expect(status).toMatchObject({ ready: true, url: `http://127.0.0.1:${port}` });
    expect(status.checks.web).toBe('ready');
  } finally {
    await close(server);
  }
});

test('can be ready without a published web port', async () => {
  mockEnvironment({ hostPorts: {} });

  const status = await inspectEnvironment();

  expect(status.url).toBeNull();
  expect(status.checks.web).toBe('ready');
  expect(status.ready).toBe(true);
});

test('propagates Docker connectivity failures instead of reporting absence', async () => {
  childProcess.execFile.mockImplementation((command, args, callback) => {
    callback(new Error('Docker unavailable'), { stdout: '', stderr: 'Cannot connect to the Docker daemon' });
  });

  await expect(inspectEnvironment()).rejects.toThrow('Docker unavailable');
});

test('rejects ambiguous ownership through instance discovery', async () => {
  childProcess.execFile.mockImplementation((command, args, callback) => callbackResult(
    callback,
    `first\thost\t${project}\t${directory}\tuser\tproject\n`
    + `second\tdatabase\t${project}\t${directory}\tuser\tproject\n`,
  ));

  await expect(inspectEnvironment()).rejects.toThrow('Multiple Compose projects');
});

test('probeHttp treats any valid HTTP status as reachable', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(503);
    response.end();
  });
  await listen(server);
  try {
    await expect(probeHttp(`http://127.0.0.1:${server.address().port}`, { timeout: 1000 })).resolves.toBe(true);
  } finally {
    await close(server);
  }
});

test.each([
  {
    name: 'per-check limit is smaller', timeout: 80, budget: 360, expected: 80,
  },
  {
    name: 'overall deadline is smaller', timeout: 500, budget: 80, expected: 80,
  },
])('remainingTimeout uses the smaller limit when $name', ({ timeout, budget, expected }) => {
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  try {
    expect(remainingTimeout({ timeout, deadline: now + budget })).toBe(expected);
  } finally {
    clock.mockRestore();
  }
});

test('wait reports unhealthy services before opening HTTP connections', async () => {
  const { server, sockets, state } = silentServer();
  await listen(server);
  mockEnvironment({
    health: 'unhealthy',
    hostPorts: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: String(server.address().port) }] },
  });
  try {
    await expect(waitForEnvironment({ timeout: 0.2 })).rejects.toMatchObject({
      exitCode: 1,
      message: /unhealthy/,
    });
    expect(state.connections).toBe(0);
  } finally {
    sockets.forEach((socket) => socket.destroy());
    await close(server);
  }
});

test('stops after HTTP exhausts the overall deadline', async () => {
  const { server, sockets } = silentServer();
  await listen(server);
  mockEnvironment({
    hostPorts: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: String(server.address().port) }] },
  });
  try {
    const status = await inspectEnvironment({}, { timeout: 500, deadline: Date.now() + 80 });
    expect(status.checks.web).toBe('pending');
    expect(status.checks.database).toBe('pending');
    expect(status.pending).toContain('web');
    expect(childProcess.execFile.mock.calls.some(([, args]) => args[0] === 'exec')).toBe(false);
  } finally {
    sockets.forEach((socket) => socket.destroy());
    await close(server);
  }
});

test('probeHttp enforces an absolute deadline for slow headers', async () => {
  const sockets = new Set();
  const server = net.createServer((socket) => {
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
  let timer;
  try {
    const pending = new Promise((resolve) => {
      timer = setTimeout(() => resolve('pending'), 300);
    });
    const result = await Promise.race([
      probeHttp(`http://127.0.0.1:${server.address().port}`, { timeout: 80 }),
      pending,
    ]);
    expect(result).toBe(false);
  } finally {
    clearTimeout(timer);
    sockets.forEach((socket) => socket.destroy());
    await close(server);
  }
});

test('probeHttp closes a continuously streaming response after headers', async () => {
  let response;
  let interval;
  let closed = false;
  let markClosed;
  let timer;
  const closedPromise = new Promise((resolve) => {
    markClosed = resolve;
  });
  const server = http.createServer((request, outgoing) => {
    response = outgoing;
    outgoing.writeHead(200, { 'Content-Type': 'text/plain' });
    outgoing.write('chunk');
    outgoing.on('error', () => clearInterval(interval));
    interval = setInterval(() => {
      if (!outgoing.destroyed && outgoing.writable) outgoing.write('chunk');
    }, 10);
    outgoing.on('close', () => {
      closed = true;
      clearInterval(interval);
      markClosed();
    });
  });
  await listen(server);
  try {
    await expect(probeHttp(`http://127.0.0.1:${server.address().port}`, { timeout: 500 }))
      .resolves.toBe(true);
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), 200);
    });
    await Promise.race([closedPromise, timeout]);
    clearTimeout(timer);
    expect(closed).toBe(true);
  } finally {
    clearTimeout(timer);
    clearInterval(interval);
    if (response) response.destroy();
    await close(server);
  }
});

function makeStatus(overrides = {}) {
  return {
    instance: project,
    state: 'running',
    mode: 'project',
    agentMode: false,
    ready: true,
    url: null,
    failedServices: [],
    checks: {
      containers: 'ready',
      health: 'ready',
      web: 'ready',
      database: 'ready',
      provisioning: 'not-applicable',
    },
    pending: [],
    ...overrides,
  };
}

test('wait polls until ready and returns zero-like success', async () => {
  let calls = 0;
  const inspectEnvironmentMock = async () => {
    calls += 1;
    return calls === 1
      ? makeStatus({
        state: 'starting',
        ready: false,
        checks: { containers: 'pending' },
        pending: ['containers'],
      })
      : makeStatus();
  };

  await expect(waitForEnvironment({ timeout: 1 }, {
    inspectEnvironment: inspectEnvironmentMock,
    pollInterval: 1,
  })).resolves.toMatchObject({ ready: true });
  expect(calls).toBe(2);
});

test('wait validates timeouts and reports bounded timeout exit status', async () => {
  expect(validateTimeout('2.5')).toBe(2.5);
  [null, true, '', -1, Infinity, NaN].forEach((value) => {
    expect(() => validateTimeout(value)).toThrow('non-negative');
  });

  await expect(waitForEnvironment({ timeout: 0 }, {
    inspectEnvironment: async () => makeStatus({ state: 'starting', ready: false, pending: ['containers'] }),
  })).rejects.toMatchObject({ exitCode: 2, message: /Timed out after 0 seconds/ });
});

test('wait names a failed required service instead of timing out', async () => {
  await expect(waitForEnvironment({ timeout: 0 }, {
    inspectEnvironment: async () => makeStatus({
      state: 'failed',
      ready: false,
      failedServices: ['database'],
      pending: ['containers'],
    }),
  })).rejects.toMatchObject({ exitCode: 1, message: /database/ });
});

test('wait fails promptly for absent and stopped environments', async () => {
  await expect(waitForEnvironment({ timeout: 10 }, {
    inspectEnvironment: async () => makeStatus({ state: 'absent', ready: false }),
  })).rejects.toThrow('No ssdev environment');
  await expect(waitForEnvironment({ timeout: 10 }, {
    inspectEnvironment: async () => makeStatus({ state: 'stopped', ready: false }),
  })).rejects.toThrow('environment is stopped');
});
