/* eslint-env jest */
const agentService = require('./agentService');

const args = {
  'image-host': 'example/host',
  'image-db': 'example/db',
  'ports-host': [],
  'ports-db': [],
  tz: 'UTC',
  'ss-env-type': 'dev',
};

test('project agents work in the mounted webroot', () => {
  const service = agentService({ ...args, mode: 'project', codingAgent: 'copilot' });

  expect(service.image).toBe('syntrocontainer/ssdev-agent-copilot:latest');
  expect(service.working_dir).toBe('/var/www/html');
  expect(service.depends_on).toEqual(['host']);
  expect(service.environment.SSDEV_MODULE_MODE).toBeUndefined();
  expect(service.group_add).toBeUndefined();
  expect(service.volumes).toContain('${PWD}:/var/www/html'); // eslint-disable-line no-template-curly-in-string
});

test('module agents work in the mounted module checkout', () => {
  const service = agentService({ ...args, mode: 'module', codingAgent: 'pi' });

  expect(service.image).toBe('syntrocontainer/ssdev-agent-pi:latest');
  expect(service.working_dir).toBe('/workspace/module');
  expect(service.depends_on).toEqual(['host']);
  expect(service.environment.SSDEV_MODULE_MODE).toBe('1');
  expect(service.group_add).toEqual(['33']);
  expect(service.volumes).toContainEqual({
    type: 'bind', source: process.cwd(), target: '/workspace/module',
  });
  expect(service.volumes).toContainEqual({
    type: 'volume', source: 'module_data', target: '/var/www/html',
  });
});

test('rejects unknown agents', () => {
  expect(() => agentService({ ...args, codingAgent: 'unknown' })).toThrow('Unknown coding agent');
});
