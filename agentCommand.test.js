/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');

const cli = path.join(__dirname, 'cli.js');
const agentProjectName = require('./docker/agentProjectName');

const configDirectories = [];

afterEach(() => {
  while (configDirectories.length) {
    fs.rmSync(configDirectories.pop(), { recursive: true, force: true });
  }
});

function fixture(mode = 'project') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-command-'));
  const binDirectory = path.join(directory, 'bin');
  const callsFile = path.join(directory, 'docker-calls.jsonl');
  const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-command-config-'));
  configDirectories.push(configDirectory);
  fs.mkdirSync(binDirectory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-command-test',
    ssdev: { mode, 'module-deps': { 'phpunit/phpunit': '^11' } },
  }));
  fs.writeFileSync(path.join(binDirectory, 'docker'), [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    "if (process.argv[2] === 'ps') {",
    '  if (process.env.SSDEV_INSTANCE_ROW) console.log(process.env.SSDEV_INSTANCE_ROW);',
    '  process.exit(0);',
    '}',
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(process.env.SSDEV_DOCKER_CALLS, JSON.stringify(args) + \'\\n\');',
    "if (args.includes('run') && args.includes('agent')) {",
    "  const file = args[args.indexOf('-f') + 1];",
    '  fs.copyFileSync(file, process.env.SSDEV_DOCKER_CALLS + \'.compose\');',
    '}',
    "if (args.includes('php') && args.includes('--no-deps')) {",
    "  const index = args.indexOf('php');",
    "  fs.appendFileSync(process.env.SSDEV_DOCKER_CALLS + '.payloads', args[index + 3] + '\\n');",
    '  process.exit(Number(process.env.SSDEV_PROVISION_EXIT || 0));',
    '}',
    'process.exit(Number(process.env.SSDEV_DOCKER_EXIT || 0));',
  ].join('\n'), { mode: 0o755 });
  return {
    directory,
    configDirectory,
    env: {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH}`,
      SSDEV_DOCKER_CALLS: callsFile,
      SSDEV_CONFIG_DIR: configDirectory,
    },
    calls: () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n')
      .filter(Boolean)
      .map(JSON.parse) : []),
    payloads: () => (fs.existsSync(`${callsFile}.payloads`)
      ? fs.readFileSync(`${callsFile}.payloads`, 'utf8').trim().split('\n').filter(Boolean)
        .map((payload) => JSON.parse(Buffer.from(payload, 'base64').toString('utf8'))) : []),
  };
}

function run(directory, env, command, args, options = {}) {
  return spawnSync(process.execPath, [command, ...args], {
    cwd: directory, encoding: 'utf8', env, input: '', ...options,
  });
}

function runWithTty(directory, env, args) {
  const preload = path.join(directory, 'tty.js');
  fs.writeFileSync(preload, 'Object.defineProperty(process.stdin, "isTTY", { value: true });');
  return spawnSync(process.execPath, ['--require', preload, cli, ...args], {
    cwd: directory, encoding: 'utf8', env, input: '',
  });
}

test('runs an interactive agent in its own Compose service', () => {
  const { directory, env, calls } = fixture();
  try {
    const result = runWithTty(directory, env, ['agent', 'copilot']);
    expect(result.status).toBe(0);
    expect(calls()).toHaveLength(1);
    const args = calls()[0];
    expect(args).toContain(agentProjectName(directory));
    expect(args.slice(args.indexOf('run'))).toEqual([
      'run', '--rm', 'agent', 'copilot',
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('reuses an existing regular instance for an agent', () => {
  const { directory, env, calls } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project',
  ].join('\t');
  try {
    const result = runWithTty(directory, { ...env, SSDEV_INSTANCE_ROW: row }, ['agent', 'copilot']);
    expect(result.status).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toContain('website');
    expect(calls()[0]).not.toContain(agentProjectName(directoryReal));
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.agent.labels['com.syntro.ssdev.mode']).toBe('user');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('inherits the running host version over conflicting package configuration', () => {
  const { directory, env, calls } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-host-version-precedence-test',
    ssdev: { 'host-version': '8.4-apache' },
  }));
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project', '8.2-apache',
  ].join('\t');
  try {
    const result = run(directory, env, cli, ['agent', 'pi', '--', '--host-version', 'native-host'], {
      env: { ...env, SSDEV_INSTANCE_ROW: row },
    });
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.2-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.2-apache');
    expect(calls()[0].slice(-2)).toEqual(['--host-version', 'native-host']);
    expect(calls().some((args) => args.includes('up'))).toBe(false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('reuses the full running host image when the package repository differs', () => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-host-image-precedence-test',
    ssdev: { 'image-host': 'example/project', 'host-version': '8.4-apache' },
  }));
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project',
    '8.2-apache', 'example/running:8.2-apache',
  ].join('\t');
  try {
    const result = run(directory, env, cli, ['agent', 'pi'], {
      env: { ...env, SSDEV_INSTANCE_ROW: row },
    });
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('example/running:8.2-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.2-apache');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('prefers an explicit CLI host version over the running instance and package configuration', () => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-cli-host-version-precedence-test',
    ssdev: { 'host-version': '8.4-apache' },
  }));
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project', '8.2-apache',
  ].join('\t');
  try {
    const result = run(directory, env, cli, ['--host-version', '8.5-apache', 'agent', 'pi'], {
      env: { ...env, SSDEV_INSTANCE_ROW: row },
    });
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.5-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.5-apache');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('applies the running host version to a legacy tagged package host', () => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-legacy-host-precedence-test',
    ssdev: { 'image-host': 'example/host:8.3-apache' },
  }));
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project', '8.2-apache',
  ].join('\t');
  try {
    const result = run(directory, env, cli, ['agent', 'pi'], {
      env: { ...env, SSDEV_INSTANCE_ROW: row },
    });
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('example/host:8.2-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:8.2-apache');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  {
    label: 'host version',
    cli: ['--host-version', '8.5-apache'],
    host: 'example/project:8.5-apache',
    agent: 'ghcr.io/syntro-opensource/ssdev-agent-pi:8.5-apache',
  },
  {
    label: 'legacy image',
    cli: ['--image-host', 'example/cli:8.6-apache'],
    host: 'example/cli:8.6-apache',
    agent: 'ghcr.io/syntro-opensource/ssdev-agent-pi:8.6-apache',
  },
])('lets an explicit CLI $label override a legacy package host', ({ cli: cliArgs, host, agent }) => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-cli-legacy-host-precedence-test',
    ssdev: { 'image-host': 'example/project:8.3-apache' },
  }));
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project', '8.2-apache',
  ].join('\t');
  try {
    const result = run(directory, env, cli, [...cliArgs, 'agent', 'pi'], {
      env: { ...env, SSDEV_INSTANCE_ROW: row },
    });
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe(host);
    expect(compose.services.agent.image).toBe(agent);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('preserves an explicit agent version when the running host version is inherited', () => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  const directoryReal = fs.realpathSync(directory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-explicit-version-precedence-test',
    ssdev: { 'host-version': '8.4-apache', 'pi-version': 'development' },
  }));
  const row = [
    'website', 'host', agentProjectName(directoryReal), directoryReal, 'user', 'project', '8.2-apache',
  ].join('\t');
  try {
    const result = run(directory, env, cli, ['agent', 'pi'], {
      env: { ...env, SSDEV_INSTANCE_ROW: row },
    });
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.2-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:development');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  ['direct', ['agent', 'copilot', '--prompt', 'implement the feature']],
  ['after --', ['agent', 'copilot', '--', '--prompt', 'implement the feature']],
])('passes unattended agent arguments %s and forwards its exit status', (label, agentArgs) => {
  const { directory, env, calls } = fixture();
  try {
    const result = runWithTty(directory, { ...env, SSDEV_DOCKER_EXIT: '23' }, agentArgs);
    expect(result.status).toBe(23);
    const args = calls()[0];
    expect(args).not.toContain('-T');
    expect(args.slice(-4)).toEqual(['agent', 'copilot', '--prompt', 'implement the feature']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('disables the TTY only when stdin is not interactive', () => {
  const { directory, env, calls } = fixture();
  try {
    const result = run(directory, env, cli, ['agent', 'copilot', '--prompt', 'implement the feature']);
    expect(result.status).toBe(0);
    expect(calls()[0]).toContain('-T');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  ['--tty', false],
  ['--no-tty', true],
])('honors explicit %s without forwarding it to the agent', (flag, noTty) => {
  const { directory, env, calls } = fixture();
  try {
    const result = run(directory, env, cli, ['agent', 'pi', flag]);
    expect(result.status).toBe(0);
    expect(calls()[0].includes('-T')).toBe(noTty);
    expect(calls()[0].slice(-2)).toEqual(['agent', 'pi']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('accepts dotted global dependency overrides without consuming native agent arguments', () => {
  const {
    directory, env, calls, payloads,
  } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  try {
    const result = run(directory, env, cli, [
      '--mode', 'module', '--module-deps.example/global=^2',
      '--module-deps.example/other', '^3',
      'agent', 'pi', '--module-deps.example/native-before=^4', '--', '--module-deps.example/native-after=^3',
    ]);
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(JSON.parse(compose.services.agent.environment.SSDEV_MODULE_CLI_OVERRIDES)).toEqual({
      moduleDepsDotted: { 'example/global': '^2', 'example/other': '^3' },
    });
    expect(payloads()[0].moduleDeps).toEqual({
      'phpunit/phpunit': '^11', 'example/global': '^2', 'example/other': '^3',
    });
    const agentArgs = calls().find((args) => args.includes('agent'));
    expect(agentArgs.slice(-2)).toEqual([
      '--module-deps.example/native-before=^4', '--module-deps.example/native-after=^3',
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('does not consume native ssdev-style options after the agent command', () => {
  const {
    directory, env, calls, payloads,
  } = fixture('module');
  const nativeArgs = [
    '--module-deps', '{"example/native":"^5"}',
    '--recipe', 'native/recipe:^1',
    '--module-app', 'native-app',
    '--host-version', 'native-host',
    '--pi-image', 'native/pi',
    '--pi-version', 'native-version',
    '--copilot-image', 'native/copilot',
    '--copilot-version', 'native-copilot-version',
    '--opencode-image', 'native/opencode',
    '--opencode-version', 'native-opencode-version',
    '--prompt', 'review',
  ];
  try {
    const result = runWithTty(directory, env, ['agent', 'pi', ...nativeArgs]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(payloads()[0].moduleDeps).toEqual({ 'phpunit/phpunit': '^11' });
    expect(payloads()[0].recipe).not.toBe('native/recipe:^1');
    const agentArgs = calls().find((args) => args.includes('agent'));
    expect(agentArgs.slice(-nativeArgs.length)).toEqual(nativeArgs);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('does not confuse an agent option value with the agent command', () => {
  const { directory, env, calls } = fixture();
  try {
    const result = run(directory, env, cli, [
      '--module-app', 'agent', '--module-deps.example/global=^2', 'agent', 'pi',
    ]);
    expect(result.status).toBe(0);
    expect(calls().find((args) => args.includes('agent')).slice(-2)).toEqual(['agent', 'pi']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('passes explicit module CLI overrides to the agent container', () => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  try {
    const result = run(directory, env, cli, [
      '--mode', 'module',
      '--recipe', 'example/cli-recipe:^1',
      '--module-deps', '{"example/cli":"^2"}',
      '--module-app', 'cli-app',
      'agent', 'pi', '--', '--prompt', 'review',
    ]);
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    const { environment } = compose.services.agent;
    expect(JSON.parse(environment.SSDEV_MODULE_CLI_OVERRIDES)).toEqual({
      recipe: 'example/cli-recipe:^1',
      moduleDeps: { 'example/cli': '^2' },
      moduleApp: 'cli-app',
    });
    expect(JSON.parse(environment.SSDEV_MODULE_CONFIG).recipe).toBe('example/cli-recipe:^1');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('resolves package images with CLI overrides before agent and preserves native arguments', () => {
  const { directory, env, calls } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-image-config-test',
    ssdev: {
      'image-host': 'ghcr.io/syntro-opensource/ssdev-host',
      'host-version': '8.3-apache',
      'pi-image': 'ghcr.io/syntro-opensource/ssdev-agent-pi',
      'pi-version': '1.10.0-8.3-apache',
      'copilot-image': 'ghcr.io/syntro-opensource/ssdev-agent-copilot',
      'opencode-image': 'ghcr.io/syntro-opensource/ssdev-agent-opencode',
    },
  }));
  try {
    const result = run(directory, env, cli, [
      '--host-version', '8.4-apache', '--pi-image', 'myregistry.example.com/custom-pi',
      '--pi-version', 'development', 'agent', 'pi', '--', '--pi-version', 'native',
    ]);
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.4-apache');
    expect(compose.services.agent.image).toBe('myregistry.example.com/custom-pi:development');
    const agentArgs = calls().find((args) => args.includes('agent'));
    expect(agentArgs.slice(-2)).toEqual(['--pi-version', 'native']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  ['pi', '1.10.0-8.3-apache'],
  ['copilot', '8.3-apache'],
  ['opencode', '8.3-apache'],
])('loads the package image configuration for %s', (agent, expectedTag) => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: `agent-package-${agent}`,
    ssdev: {
      'image-host': 'ghcr.io/syntro-opensource/ssdev-host',
      'host-version': '8.3-apache',
      'pi-image': 'ghcr.io/syntro-opensource/ssdev-agent-pi',
      'pi-version': '1.10.0-8.3-apache',
      'copilot-image': 'ghcr.io/syntro-opensource/ssdev-agent-copilot',
      'opencode-image': 'ghcr.io/syntro-opensource/ssdev-agent-opencode',
    },
  }));
  try {
    const result = run(directory, env, cli, ['agent', agent]);
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.agent.image).toBe(`ghcr.io/syntro-opensource/ssdev-agent-${agent}:${expectedTag}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('does not rewrite an explicit package agent version when host version changes', () => {
  const { directory, env } = fixture();
  const callsFile = env.SSDEV_DOCKER_CALLS;
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-explicit-version-test',
    ssdev: { 'host-version': '8.3-apache', 'pi-version': '1.10.0-8.3-apache' },
  }));
  try {
    const result = run(directory, env, cli, ['--host-version', '8.5-apache', 'agent', 'pi']);
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${callsFile}.compose`, 'utf8'));
    expect(compose.services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.5-apache');
    expect(compose.services.agent.image).toBe('ghcr.io/syntro-opensource/ssdev-agent-pi:1.10.0-8.3-apache');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('does not confuse an image option value with the agent command', () => {
  const { directory, env, calls } = fixture();
  try {
    const result = run(directory, env, cli, [
      '--pi-version', 'agent', 'agent', 'pi',
    ]);
    expect(result.status).toBe(0);
    expect(calls().find((args) => args.includes('agent')).slice(-2)).toEqual(['agent', 'pi']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('warns that Git worktree metadata is not mounted into the agent', () => {
  const { directory, env } = fixture();
  try {
    fs.writeFileSync(path.join(directory, '.git'), 'gitdir: /tmp/main/.git/worktrees/agent\n');
    const result = runWithTty(directory, env, ['agent', 'copilot']);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Git worktree detected');
    expect(result.stderr).toContain('Git commands');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('ensures existing module provisioning before starting the agent', () => {
  const {
    directory, env, calls, payloads,
  } = fixture('module');
  try {
    const result = run(directory, env, cli, ['agent', 'pi', 'review the module']);
    expect(result.status).toBe(0);
    expect(calls()).toHaveLength(3);
    expect(payloads()[0].action).toBe('ensure');
    expect(payloads()[0].moduleDeps).toEqual({ 'phpunit/phpunit': '^11' });
    expect(payloads()[1].action).toBe('prepare-agent');
    const agentArgs = calls()[2];
    expect(agentArgs).not.toContain('--no-deps');
    expect(agentArgs.slice(-3)).toEqual(['agent', 'pi', 'review the module']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('mounts the selected user configuration read-only', () => {
  const {
    directory, env, calls, configDirectory,
  } = fixture();
  const configRoot = path.join(configDirectory, 'custom-config');
  const source = path.join(configDirectory, 'native-pi');
  fs.mkdirSync(configRoot);
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(configRoot, 'config.json'), JSON.stringify({
    agents: { pi: { configDir: source } },
  }));
  try {
    const result = run(directory, { ...env, SSDEV_CONFIG_DIR: configRoot }, cli, ['agent', 'pi']);
    expect(result.status).toBe(0);
    const compose = YAML.parse(fs.readFileSync(`${env.SSDEV_DOCKER_CALLS}.compose`, 'utf8'));
    const mountedSource = fs.realpathSync(source);
    expect(compose.services.agent.volumes.filter((volume) => volume.target === '/opt/ssdev/user-config')).toEqual([
      {
        type: 'bind', source: mountedSource, target: '/opt/ssdev/user-config', read_only: true,
      },
    ]);
    expect(compose.services.agent.environment.SSDEV_AGENT_NAME).toBe('pi');
    expect(calls()).toHaveLength(1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('reports malformed user configuration before calling Docker', () => {
  const {
    directory, env, calls, configDirectory,
  } = fixture();
  const configRoot = path.join(configDirectory, 'broken-config');
  fs.mkdirSync(configRoot);
  fs.writeFileSync(path.join(configRoot, 'config.json'), '{broken');
  try {
    const result = run(directory, { ...env, SSDEV_CONFIG_DIR: configRoot }, cli, ['agent', 'pi']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('malformed JSON');
    expect(calls()).toHaveLength(0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects project settings that attempt to select a host configDir', () => {
  const { directory, env, calls } = fixture();
  const projectSource = path.join(directory, 'project-selected');
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-project-config-boundary',
    ssdev: { agents: { pi: { configDir: projectSource } } },
  }));
  try {
    const result = run(directory, env, cli, ['agent', 'pi']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/agents/);
    expect(calls()).toHaveLength(0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
