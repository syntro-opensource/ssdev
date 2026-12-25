/* eslint-env jest */
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('child_process', () => ({ execFile: jest.fn() }));

const {
  findInstance, requireInstance, bindings, webUrl, formatAddress, assertProjectAvailable,
} = require('./instance');
const agentProjectName = require('./agentProjectName');

// Queue Docker subprocess responses in call order, including legacy Compose lookups.
function reply(stdout) {
  childProcess.execFile.mockImplementationOnce((command, args, callback) => callback(null, { stdout, stderr: '' }));
}

beforeEach(() => childProcess.execFile.mockReset());

// Discovery filters by worktree, service, ownership marker, and legacy project name.
test('finds only host or database services in the current directory', async () => {
  const project = agentProjectName(process.cwd());
  const directory = fs.realpathSync(process.cwd());
  reply(`other\tredis\n${project}\thost\t${project}\t${directory}\n${project}\tdatabase\t${project}\t${directory}\n`);
  await expect(findInstance()).resolves.toEqual({ project, agent: true });
  expect(childProcess.execFile.mock.calls[0][1]).toContain('label=com.docker.compose.project.working_dir');
});

test('reports missing and ambiguous instances', async () => {
  reply('other\tredis\n');
  await expect(requireInstance()).rejects.toThrow('No running ssdev instance');
  const marker = agentProjectName(process.cwd());
  const directory = fs.realpathSync(process.cwd());
  reply(`first\thost\t${marker}\t${directory}\nsecond\tdatabase\t${marker}\t${directory}\n`);
  await expect(findInstance()).rejects.toThrow('Multiple Compose projects');
});

test('ignores an unrelated project with a database service', async () => {
  reply('tools\tdatabase\t');
  reply('{"name":"website"}');
  await expect(findInstance()).resolves.toBeNull();
});

test('ignores an unrelated project alongside a labeled ssdev instance', async () => {
  const directory = fs.realpathSync(process.cwd());
  const marker = agentProjectName(directory);
  reply(`website\thost\t${marker}\t${directory}\tuser\tproject\ntools\tdatabase\t\t${directory}`);
  reply('{"name":"website"}');
  await expect(findInstance(directory)).resolves.toEqual({ project: 'website', agent: false, mode: 'project' });
});

test('ignores an unrelated project alongside a legacy ssdev instance', async () => {
  const directory = fs.realpathSync(process.cwd());
  reply(`website\tdatabase\t\t${directory}\ntools\thost\t\t${directory}`);
  reply('{"name":"website"}');
  await expect(findInstance(directory)).resolves.toEqual({ project: 'website', agent: false });
});

test('rejects multiple genuine ssdev instances alongside unrelated projects', async () => {
  const directory = fs.realpathSync(process.cwd());
  const marker = agentProjectName(directory);
  reply(`first\thost\t${marker}\t${directory}\nsecond\tdatabase\t${marker}\t${directory}\ntools\thost\t\t${directory}`);
  reply('{"name":"first"}');
  await expect(findInstance(directory)).rejects.toThrow('Multiple Compose projects');
});

test('ignores multiple unrelated projects without an ssdev instance', async () => {
  const directory = fs.realpathSync(process.cwd());
  reply(`tools\tdatabase\t\t${directory}\nother\thost\t\t${directory}`);
  reply('{"name":"website"}');
  await expect(findInstance(directory)).resolves.toBeNull();
});

test('accepts a legacy user project matching the effective Compose name', async () => {
  reply(`website\tdatabase\t\t${fs.realpathSync(process.cwd())}`);
  reply('{"name":"website"}');
  await expect(findInstance()).resolves.toEqual({ project: 'website', agent: false });
});

test('accepts a legacy user project when only the ownership label is missing', async () => {
  const directory = fs.realpathSync(process.cwd());
  reply(`website\tdatabase\t\t${directory}\tuser\tproject`);
  reply('{"name":"website"}');
  await expect(findInstance(directory)).resolves.toEqual({ project: 'website', agent: false, mode: 'project' });
});

test('does not infer agent mode from an ownership label on a legacy user project', async () => {
  const directory = fs.realpathSync(process.cwd());
  const marker = agentProjectName(directory);
  reply(`website\tdatabase\t${marker}\t${directory}\t\t`);
  await expect(findInstance(directory)).resolves.toEqual({ project: 'website', agent: false });
});

test('accepts an owned legacy user project without requiring its current Compose name', async () => {
  const directory = fs.realpathSync(process.cwd());
  const marker = agentProjectName(directory);
  reply(`legacy-user\tdatabase\t${marker}\t${directory}\t\t`);

  await expect(findInstance(directory)).resolves.toEqual({ project: 'legacy-user', agent: false });
});

test('can look up stopped containers for cleanup', async () => {
  const project = agentProjectName(process.cwd());
  reply(`${project}\tdatabase\t${project}\t${fs.realpathSync(process.cwd())}`);
  await expect(findInstance(process.cwd(), {}, true)).resolves.toEqual({ project, agent: true });
  expect(childProcess.execFile.mock.calls[0][1]).toContain('--all');
});

test('does not treat a labeled regular instance as agent mode', async () => {
  const directory = fs.realpathSync(process.cwd());
  const project = agentProjectName(directory);
  reply(`${project}\thost\t${project}\t${directory}\tuser\tproject\n`);
  await expect(findInstance(directory)).resolves.toEqual({ project, agent: false, mode: 'project' });
});

test('preserves instance and development modes from ownership labels', async () => {
  const directory = fs.realpathSync(process.cwd());
  const project = agentProjectName(directory);
  reply(`${project}\thost\t${project}\t${directory}\tagent\tmodule\n`);
  await expect(findInstance(directory)).resolves.toEqual({ project, agent: true, mode: 'module' });
});

test('preserves the resolved host version from instance labels', async () => {
  const directory = fs.realpathSync(process.cwd());
  const project = agentProjectName(directory);
  reply(`${project}\thost\t${project}\t${directory}\tuser\tproject\t8.2-apache\n`);
  await expect(findInstance(directory)).resolves.toEqual({
    project, agent: false, mode: 'project', hostVersion: '8.2-apache',
  });
  expect(childProcess.execFile.mock.calls[0][1].join(' ')).toContain('com.syntro.ssdev.host-version');
});

test('preserves the full running host image from instance labels', async () => {
  const directory = fs.realpathSync(process.cwd());
  const project = agentProjectName(directory);
  reply(`${project}\thost\t${project}\t${directory}\tuser\tproject\t8.2-apache\texample/running:8.2-apache\n`);
  await expect(findInstance(directory)).resolves.toEqual({
    project,
    agent: false,
    mode: 'project',
    hostVersion: '8.2-apache',
    hostImage: 'example/running:8.2-apache',
  });
  expect(childProcess.execFile.mock.calls[0][1].join(' ')).toContain('com.syntro.ssdev.host-image');
});

test('does not adopt a matching ownership marker from another directory', async () => {
  const directory = fs.realpathSync(process.cwd());
  const project = agentProjectName(directory);
  reply(`${project}\thost\t${project}\t/some/other/directory\tagent\tmodule\n`);
  await expect(findInstance(directory)).resolves.toBeNull();
});

test('finds and inspects instances with symlinked Compose working-directory labels', async () => {
  const directory = fs.realpathSync(process.cwd());
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-instance-link-'));
  const link = path.join(parent, 'checkout');
  fs.symlinkSync(directory, link, 'dir');
  const project = agentProjectName(directory);
  const row = `${project}\thost\t${project}\t${link}\tuser\tproject`;
  childProcess.execFile.mockImplementation((command, args, callback) => {
    if (args[0] === 'ps') {
      const isBindings = args.some((arg) => arg.includes('{{.ID}}'));
      const stdout = isBindings ? `container-id\t${link}` : row;
      callback(null, { stdout, stderr: '' });
      return;
    }
    callback(null, {
      stdout: JSON.stringify({ '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }] }),
      stderr: '',
    });
  });
  try {
    const instance = await findInstance(link);
    await expect(instance).toEqual({ project, agent: false, mode: 'project' });
    const addresses = await bindings(instance, 'host', link);
    expect(webUrl(addresses)).toBe('http://127.0.0.1:8080');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

// Port reporting uses inspected container bindings rather than configured assumptions.
test('uses actual inspected bindings and formats custom ports and IPv6', async () => {
  reply(`container-id\t${fs.realpathSync(process.cwd())}`);
  reply(JSON.stringify({ '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }, { HostIp: '::', HostPort: '8080' }] }));
  const addresses = await bindings({ project: 'example' }, 'host');
  expect(webUrl(addresses)).toBe('http://localhost:8080');
  expect(formatAddress(addresses[1])).toBe('[::]:8080');
  expect(webUrl([{ host: '127.0.0.1', port: '80' }])).toBe('http://127.0.0.1');
});

test('returns no bindings for a running unpublished service', async () => {
  reply(`container-id\t${fs.realpathSync(process.cwd())}`);
  reply('{"3306/tcp":null}');
  await expect(bindings({ project: 'example' }, 'database')).resolves.toEqual([]);
});

test('still rejects a missing running service', async () => {
  reply('');
  await expect(bindings({ project: 'example' }, 'database')).rejects.toThrow('No running database service');
});

test('discovers all custom targets and prefers target 80 for the web URL', async () => {
  reply(`container-id\t${fs.realpathSync(process.cwd())}`);
  reply(JSON.stringify({
    '8080/tcp': [{ HostIp: '0.0.0.0', HostPort: '8081' }],
    '9000/udp': [{ HostIp: '127.0.0.1', HostPort: '9001' }],
  }));
  const addresses = await bindings({ project: 'example' }, 'host');
  expect(addresses).toHaveLength(2);
  expect(webUrl(addresses)).toBe('http://localhost:8081');
  // A target-80 TCP binding takes precedence over the first custom target.
  expect(webUrl([...addresses, {
    host: '127.0.0.1', port: '8000', target: 80, protocol: 'tcp',
  }])).toBe('http://127.0.0.1:8000');
});

test('rejects a user-mode project already owned by another directory', async () => {
  reply('{"name":"website"}');
  reply('/some/other/website');
  await expect(assertProjectAvailable({ composeOptions: [], config: ['compose.yml'] })).rejects.toThrow('another directory');
});
