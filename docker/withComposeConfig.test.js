/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const YAML = require('yaml');

jest.mock('./instance', () => ({ findInstance: jest.fn() }));
const { findInstance } = require('./instance');
const withComposeConfig = require('./withComposeConfig');
const agentProjectName = require('./agentProjectName');

// Use module mode to exercise both managed volumes as well as web and database ports.
const args = {
  mode: 'module',
  agent: true,
  'image-host': 'example/host',
  'image-db': 'example/db',
  'ports-host': ['8080:80'],
  'ports-db': ['13306:3306'],
  tz: 'UTC',
  'ss-env-type': 'dev',
};

// Only the override-resolution case needs a real Docker Compose executable.
const composeAvailable = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0;

(composeAvailable ? test : test.skip)('agent override replaces configured ports and isolates managed volume names', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-compose-'));
  const cwd = jest.spyOn(process, 'cwd').mockReturnValue(directory);
  // Conflicting custom ports and external volumes ensure the agent override takes precedence.
  fs.writeFileSync(path.join(directory, 'docker-compose.yml'), [
    'services:', '  host:', '    ports:', '      - "9999:80"',
    '  database:', '    ports:', '      - "13307:3306"',
    'volumes:', '  db_data:', '    name: shared-db', '    external: true',
    '  module_data:', '    name: shared-module', '    external: true', '',
  ].join('\n'));
  findInstance.mockResolvedValue(null);
  try {
    await withComposeConfig(args, async (config) => {
      // Resolve the merged files with Compose rather than inspecting overrides in isolation.
      const options = config.composeOptions.flat();
      const files = config.config.flatMap((file) => ['-f', file]);
      const output = execFileSync('docker', ['compose', ...options, ...files, 'config', '--format', 'json'], { encoding: 'utf8' });
      const resolved = JSON.parse(output);
      expect(resolved.services.host.ports).toEqual([expect.objectContaining({ target: 80, host_ip: '127.0.0.1' })]);
      expect(resolved.services.database.ports).toEqual([expect.objectContaining({ target: 3306, host_ip: '127.0.0.1' })]);
      expect(resolved.services.host.ports[0].published).toBeUndefined();
      expect(resolved.services.database.ports[0].published).toBeUndefined();
      expect(resolved.volumes.db_data.name).toBe(`${agentProjectName(directory)}_db_data`);
      expect(resolved.volumes.module_data.name).toBe(`${agentProjectName(directory)}_module_data`);
      expect(resolved.volumes.db_data.external).not.toBe(true);
    });
  } finally {
    cwd.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses to switch modes without stopping the running instance', async () => {
  findInstance.mockResolvedValue({ project: 'existing', agent: false });
  await expect(withComposeConfig({ ...args, starting: true }, jest.fn())).rejects.toThrow('ssdev down');
  findInstance.mockResolvedValue({ project: agentProjectName(process.cwd()), agent: true });
  await expect(withComposeConfig({ ...args, agent: false, starting: true }, jest.fn())).rejects.toThrow('ssdev down');
});

test('passes the existing instance mode to the callback', async () => {
  findInstance.mockResolvedValue({ project: 'existing-agent', agent: true, mode: 'module' });
  const callback = jest.fn();
  await withComposeConfig({ ...args, mode: 'project', agent: true }, callback);
  expect(callback).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
    agent: true,
    mode: 'module',
  }));
});

test('reuses the running instance host version in host and agent images', async () => {
  findInstance.mockResolvedValue({
    project: 'existing-agent', agent: true, mode: 'module', hostVersion: '8.2-apache',
  });
  const callback = jest.fn(async (config) => {
    const compose = YAML.parse(fs.readFileSync(config.config[0], 'utf8'));
    expect(compose.services.host.image).toBe('example/host:8.2-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.2-apache');
  });
  await withComposeConfig({ ...args, codingAgent: 'pi' }, callback);
});

test('preserves an explicit agent version when reusing an instance', async () => {
  findInstance.mockResolvedValue({
    project: 'existing-agent', agent: true, mode: 'module', hostVersion: '8.2-apache',
  });
  await withComposeConfig({
    ...args, codingAgent: 'pi', 'pi-version': '1.10.0-8.5-apache',
  }, async (config) => {
    const compose = YAML.parse(fs.readFileSync(config.config[0], 'utf8'));
    expect(compose.services.host.image).toBe('example/host:8.2-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:1.10.0-8.5-apache');
  });
});

test('prefers an explicit host version over the instance label', async () => {
  findInstance.mockResolvedValue({
    project: 'existing-agent', agent: true, mode: 'module', hostVersion: '8.2-apache',
  });
  await withComposeConfig({
    ...args, codingAgent: 'pi', 'host-version': '8.5-apache',
  }, async (config) => {
    const compose = YAML.parse(fs.readFileSync(config.config[0], 'utf8'));
    expect(compose.services.host.image).toBe('example/host:8.5-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.5-apache');
  });
});

test('keeps a legacy tagged host authoritative over the instance label', async () => {
  findInstance.mockResolvedValue({
    project: 'existing-agent', agent: true, mode: 'module', hostVersion: '8.2-apache',
  });
  await withComposeConfig({
    ...args, codingAgent: 'pi', 'image-host': 'example/host:8.3-apache',
  }, async (config) => {
    const compose = YAML.parse(fs.readFileSync(config.config[0], 'utf8'));
    expect(compose.services.host.image).toBe('example/host:8.3-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.3-apache');
  });
});

test('requires a current-directory instance when requested', async () => {
  findInstance.mockResolvedValue(null);
  const callback = jest.fn();
  await expect(withComposeConfig({ ...args, requireRunning: true }, callback)).rejects.toThrow('No running ssdev instance');
  expect(callback).not.toHaveBeenCalled();
});

test('skips optional project-mode work when no instance exists', async () => {
  findInstance.mockResolvedValue(null);
  const callback = jest.fn();
  await expect(withComposeConfig({ ...args, mode: 'project', skipIfNoInstance: true }, callback))
    .resolves.toBeUndefined();
  expect(callback).not.toHaveBeenCalled();
});

test('selects stopped instances for cleanup when none are running', async () => {
  findInstance.mockReset();
  // The first lookup checks running instances; the second includes stopped containers.
  findInstance.mockResolvedValueOnce(null).mockResolvedValueOnce({ project: 'legacy', agent: false });
  await withComposeConfig({ ...args, allowStopped: true }, (config) => {
    expect(config.composeOptions).toContainEqual(['--project-name', 'legacy']);
  });
  expect(findInstance).toHaveBeenLastCalledWith(process.cwd(), expect.any(Object), true);
});
