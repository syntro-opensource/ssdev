/* eslint-env jest */
const childProcess = require('child_process');

jest.mock('child_process', () => ({ execFile: jest.fn() }));

const {
  findInstance, requireInstance, bindings, webUrl, formatAddress, assertProjectAvailable,
} = require('./instance');
const agentProjectName = require('./agentProjectName');

function reply(stdout) {
  childProcess.execFile.mockImplementationOnce((command, args, callback) => callback(null, { stdout, stderr: '' }));
}

beforeEach(() => childProcess.execFile.mockReset());

test('finds only host or database services in the current directory', async () => {
  const project = agentProjectName(process.cwd());
  reply(`other\tredis\n${project}\thost\n${project}\tdatabase\n`);
  await expect(findInstance()).resolves.toEqual({ project, agent: true });
  expect(childProcess.execFile.mock.calls[0][1]).toContain(`label=com.docker.compose.project.working_dir=${process.cwd()}`);
});

test('reports missing and ambiguous instances', async () => {
  reply('other\tredis\n');
  await expect(requireInstance()).rejects.toThrow('No running ssdev instance');
  reply('first\thost\nsecond\tdatabase\n');
  await expect(findInstance()).rejects.toThrow('Multiple Compose projects');
});

test('uses actual inspected bindings and formats custom ports and IPv6', async () => {
  reply('container-id');
  reply(JSON.stringify({ '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }, { HostIp: '::', HostPort: '8080' }] }));
  const addresses = await bindings({ project: 'example' }, 'host', 80);
  expect(webUrl(addresses)).toBe('http://localhost:8080');
  expect(formatAddress(addresses[1])).toBe('[::]:8080');
  expect(webUrl([{ host: '127.0.0.1', port: '80' }])).toBe('http://127.0.0.1');
});

test('reports an unpublished port', async () => {
  reply('container-id');
  reply('{}');
  await expect(bindings({ project: 'example' }, 'database', 3306)).rejects.toThrow('No published TCP port 3306');
});

test('rejects a user-mode project already owned by another directory', async () => {
  reply('{"name":"website"}');
  reply('/some/other/website');
  await expect(assertProjectAvailable({ composeOptions: [], config: ['compose.yml'] })).rejects.toThrow('another directory');
});
