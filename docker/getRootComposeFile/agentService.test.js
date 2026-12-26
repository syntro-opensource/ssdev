/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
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

  expect(service.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-copilot:8.4-apache');
  expect(service.entrypoint).toEqual(['/usr/local/bin/ssdev-agent']);
  expect(service.working_dir).toBe('/var/www/html');
  expect(service.depends_on).toEqual(['host']);
  expect(service.environment.SSDEV_MODULE_MODE).toBeUndefined();
  expect(service.group_add).toBeUndefined();
  expect(service.volumes).toContain('${PWD}:/var/www/html'); // eslint-disable-line no-template-curly-in-string
});

test('module agents work in the mounted module checkout', () => {
  const service = agentService({ ...args, mode: 'module', codingAgent: 'pi' });

  expect(service.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache');
  expect(service.entrypoint).toEqual(['/usr/local/bin/ssdev-agent']);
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

test.each([
  ['project', {
    SSDEV_MODE: 'project',
    SSDEV_PROJECT_DIR: '/var/www/html',
    SSDEV_APP_DIR: '/var/www/html',
    SSDEV_VENDOR_DIR: '/var/www/html/vendor',
    SSDEV_BIN_DIR: '/var/www/html/vendor/bin',
    SSDEV_APP_URL: 'http://host',
  }],
  ['module', {
    SSDEV_MODE: 'module',
    SSDEV_PROJECT_DIR: '/workspace/module',
    SSDEV_APP_DIR: '/var/www/html',
    SSDEV_VENDOR_DIR: '/var/www/html/vendor',
    SSDEV_BIN_DIR: '/var/www/html/vendor/bin',
    SSDEV_APP_URL: 'http://host',
  }],
])('exposes the %s development environment to agents', (mode, expected) => {
  const service = agentService({ ...args, mode, codingAgent: 'pi' });

  expect(service.environment).toEqual(expect.objectContaining(expected));
});

test.each(['project', 'module'])('preserves Silverstripe environment for a Linux %s agent', (mode) => {
  const platform = jest.spyOn(os, 'platform').mockReturnValue('linux');
  const uid = jest.spyOn(process, 'getuid').mockReturnValue(501);
  const gid = jest.spyOn(process, 'getgid').mockReturnValue(20);
  try {
    const service = agentService({ ...args, mode, codingAgent: 'pi' });
    expect(service.user).toBe('501:20');
    expect(service.environment).toEqual(expect.objectContaining({
      HOME: '/tmp',
      SS_DEFAULT_ADMIN_USERNAME: 'admin',
      SS_DEFAULT_ADMIN_PASSWORD: 'admin',
      SS_DATABASE_SERVER: 'database',
      SS_DATABASE_NAME: 'ss_default',
      SS_DATABASE_USERNAME: 'root',
      SS_DATABASE_PASSWORD: 'silverstripe',
      SS_ENVIRONMENT_TYPE: 'dev',
      TZ: 'UTC',
    }));
    expect(service.environment.APACHE_RUN_USER).toBeUndefined();
    expect(service.volumes).not.toContain('/etc/passwd:/etc/passwd:ro');
  } finally {
    platform.mockRestore();
    uid.mockRestore();
    gid.mockRestore();
  }
});

test('rejects a root Linux host instead of starting an agent with unwritable bind mounts', () => {
  const platform = jest.spyOn(os, 'platform').mockReturnValue('linux');
  const uid = jest.spyOn(process, 'getuid').mockReturnValue(0);
  const gid = jest.spyOn(process, 'getgid').mockReturnValue(0);
  try {
    expect(() => agentService({ ...args, mode: 'project', codingAgent: 'pi' }))
      .toThrow('non-root Linux host user');
  } finally {
    platform.mockRestore();
    uid.mockRestore();
    gid.mockRestore();
  }
});

test('provides current module configuration and read-only provisioning helpers', () => {
  const service = agentService({
    ...args,
    mode: 'module',
    codingAgent: 'pi',
    recipe: 'example/recipe:^1',
    'module-deps': { 'example/package': '^2' },
    'module-app': 'development/app',
    agentOverrides: { recipe: 'example/cli-recipe:^3' },
  });
  const commands = path.join(__dirname, '..', '..', 'commands');
  expect(JSON.parse(service.environment.SSDEV_MODULE_CONFIG)).toEqual({
    recipe: 'example/recipe:^1',
    moduleDeps: { 'example/package': '^2' },
    moduleApp: 'development/app',
  });
  expect(JSON.parse(service.environment.SSDEV_MODULE_CLI_OVERRIDES)).toEqual({
    recipe: 'example/cli-recipe:^3',
  });
  expect(service.volumes).toEqual(expect.arrayContaining([
    {
      type: 'bind',
      source: path.join(commands, 'moduleProvisioning.php'),
      target: '/opt/ssdev/moduleProvisioning.php',
      read_only: true,
    },
    {
      type: 'bind',
      source: path.join(commands, 'moduleConfig.js'),
      target: '/opt/ssdev/moduleConfig.js',
      read_only: true,
    },
    {
      type: 'bind',
      source: path.join(__dirname, '..', '..', 'docker', 'agents', 'ssdev-update-module-deps.js'),
      target: '/usr/local/bin/ssdev-update-module-deps',
      read_only: true,
    },
  ]));
});

test('uses custom agent repositories and explicit tags verbatim', () => {
  const service = agentService({
    ...args,
    mode: 'project',
    codingAgent: 'pi',
    'host-version': '8.5-apache',
    'pi-image': 'myregistry.example.com:5000/custom-pi',
    'pi-version': '1.10.0-8.4-apache',
  });

  expect(service.image).toBe('myregistry.example.com:5000/custom-pi:1.10.0-8.4-apache');
});

test('rejects unknown agents', () => {
  expect(() => agentService({ ...args, codingAgent: 'unknown' })).toThrow('Unknown coding agent');
});

test('the wrapper default resolves to the mounted agentStart.js', () => {
  const wrapperPath = path.join(__dirname, '..', 'agents', 'ssdev-agent.sh');
  const wrapper = fs.readFileSync(wrapperPath, 'utf8');

  expect(wrapper).toContain('/opt/ssdev/agents/agentStart.js');
  // The Compose entrypoint executes the bind-mounted file directly.
  expect(wrapper.startsWith('#!/usr/bin/env bash')).toBe(true);
  fs.accessSync(wrapperPath, fs.constants.X_OK);
});

test.each(['project', 'module'])('%s agents bind-mount the context helpers read-only', (mode) => {
  const service = agentService({ ...args, mode, codingAgent: 'copilot' });
  const agentsDir = path.join(__dirname, '..', 'agents');
  [
    ['ssdev-agent.sh', '/usr/local/bin/ssdev-agent'],
    ['agentStart.js', '/opt/ssdev/agents/agentStart.js'],
    ['agentContext.js', '/opt/ssdev/agents/agentContext.js'],
  ].forEach(([file, target]) => {
    expect(service.volumes).toContainEqual({
      type: 'bind', source: path.join(agentsDir, file), target, read_only: true,
    });
  });
});
