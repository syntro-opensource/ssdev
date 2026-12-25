/* eslint-env jest */
const getDefaultComposeContent = require('./defaultComposeContent');

const args = {
  'image-host': 'example/host',
  'host-version': '8.3-apache',
  'image-db': 'example/db',
  'ports-host': [],
  'ports-db': [],
  tz: 'UTC',
  'ss-env-type': 'dev',
  mode: 'project',
};

test.each(['pi', 'copilot', 'opencode'])('generates host and %s images without changing the database image', (agent) => {
  const compose = getDefaultComposeContent({ ...args, codingAgent: agent });

  expect(compose.services.host.image).toBe('example/host:8.3-apache');
  expect(compose.services.host.labels['com.syntro.ssdev.host-version']).toBe('8.3-apache');
  expect(compose.services.host.labels['com.syntro.ssdev.host-image']).toBe('example/host:8.3-apache');
  expect(compose.services.database.image).toBe('example/db');
  expect(compose.services.agent.image).toBe(`ghcr.io/syntro-opensource/ssdev-agent-${agent}:8.3-apache`);
  expect(compose.services.agent.labels['com.syntro.ssdev.host-version']).toBe('8.3-apache');
});
