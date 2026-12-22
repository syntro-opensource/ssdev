/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cli = path.join(__dirname, 'cli.js');

function fixture(mode = 'project') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-command-'));
  const binDirectory = path.join(directory, 'bin');
  const callsFile = path.join(directory, 'docker-calls.jsonl');
  fs.mkdirSync(binDirectory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'agent-command-test',
    ssdev: { mode, 'module-deps': { 'phpunit/phpunit': '^11' } },
  }));
  fs.writeFileSync(path.join(binDirectory, 'docker'), [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    "if (process.argv[2] === 'ps') process.exit(0);",
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(process.env.SSDEV_DOCKER_CALLS, JSON.stringify(args) + \'\\n\');',
    "if (args.includes('php') && args.includes('--no-deps')) {",
    "  const index = args.indexOf('php');",
    "  fs.appendFileSync(process.env.SSDEV_DOCKER_CALLS + '.payloads', args[index + 3] + '\\n');",
    '  process.exit(Number(process.env.SSDEV_PROVISION_EXIT || 0));',
    '}',
    'process.exit(Number(process.env.SSDEV_DOCKER_EXIT || 0));',
  ].join('\n'), { mode: 0o755 });
  return {
    directory,
    env: {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH}`,
      SSDEV_DOCKER_CALLS: callsFile,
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
    expect(args.slice(args.indexOf('run'))).toEqual([
      'run', '--rm', 'agent', 'copilot',
    ]);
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
    expect(args).toContain('-T');
    expect(args.slice(-4)).toEqual(['agent', 'copilot', '--prompt', 'implement the feature']);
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
