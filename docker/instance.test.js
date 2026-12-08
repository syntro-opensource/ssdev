/* eslint-env jest */
const childProcess = require('child_process');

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
  reply(`other\tredis\n${project}\thost\t${project}\n${project}\tdatabase\t${project}\n`);
  await expect(findInstance()).resolves.toEqual({ project, agent: true });
  expect(childProcess.execFile.mock.calls[0][1]).toContain(`label=com.docker.compose.project.working_dir=${process.cwd()}`);
});

test('reports missing and ambiguous instances', async () => {
  reply('other\tredis\n');
  await expect(requireInstance()).rejects.toThrow('No running ssdev instance');
  const marker = agentProjectName(process.cwd());
  reply(`first\thost\t${marker}\nsecond\tdatabase\t${marker}\n`);
  await expect(findInstance()).rejects.toThrow('Multiple Compose projects');
});

test('ignores an unrelated project with a database service', async () => {
  reply('tools\tdatabase\t');
  reply('{"name":"website"}');
  await expect(findInstance()).resolves.toBeNull();
});

test('accepts a legacy user project matching the effective Compose name', async () => {
  reply('website\tdatabase\t');
  reply('{"name":"website"}');
  await expect(findInstance()).resolves.toEqual({ project: 'website', agent: false });
});

test('can look up stopped containers for cleanup', async () => {
  const project = agentProjectName(process.cwd());
  reply(`${project}\tdatabase\t${project}`);
  await expect(findInstance(process.cwd(), {}, true)).resolves.toEqual({ project, agent: true });
  expect(childProcess.execFile.mock.calls[0][1]).toContain('--all');
});

// Port reporting uses inspected container bindings rather than configured assumptions.
test('uses actual inspected bindings and formats custom ports and IPv6', async () => {
  reply('container-id');
  reply(JSON.stringify({ '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }, { HostIp: '::', HostPort: '8080' }] }));
  const addresses = await bindings({ project: 'example' }, 'host');
  expect(webUrl(addresses)).toBe('http://localhost:8080');
  expect(formatAddress(addresses[1])).toBe('[::]:8080');
  expect(webUrl([{ host: '127.0.0.1', port: '80' }])).toBe('http://127.0.0.1');
});

test('returns no bindings for a running unpublished service', async () => {
  reply('container-id');
  reply('{"3306/tcp":null}');
  await expect(bindings({ project: 'example' }, 'database')).resolves.toEqual([]);
});

test('still rejects a missing running service', async () => {
  reply('');
  await expect(bindings({ project: 'example' }, 'database')).rejects.toThrow('No running database service');
});

test('discovers all custom targets and prefers target 80 for the web URL', async () => {
  reply('container-id');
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
