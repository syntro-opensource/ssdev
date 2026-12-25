/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const agentProjectName = require('./docker/agentProjectName');

const cli = path.join(__dirname, 'cli.js');

function fixture(dockerSource) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-status-cli-'));
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  const source = typeof dockerSource === 'function' ? dockerSource(directory) : dockerSource;
  fs.writeFileSync(path.join(bin, 'docker'), `#!/usr/bin/env node\n${source}`, { mode: 0o755 });
  return {
    directory,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  };
}

function run(args, context) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: context.directory,
    env: context.env,
    encoding: 'utf8',
  });
}

function readyDockerSource(project) {
  return `
const args = process.argv.slice(2);
const directory = process.cwd();
if (args[0] === 'ps') {
  if (args.some((argument) => argument.includes('com.syntro.ssdev.instance'))) {
    console.log('${project}\\thost\\t${project}\\t' + directory + '\\tuser\\tproject');
  } else if (args.some((argument) => argument.includes('{{.State}}'))) {
    console.log('host-id\\thost\\trunning\\t' + directory);
    console.log('database-id\\tdatabase\\trunning\\t' + directory);
  } else {
    const filter = args.find((argument) => argument.startsWith('label=com.docker.compose.service='));
    const service = filter ? filter.slice('label=com.docker.compose.service='.length) : 'host';
    console.log(service + '-id\\t' + directory);
  }
} else if (args[0] === 'inspect') {
  if (args.includes('{{json .State}}')) console.log('{"Status":"running"}\\n{"Status":"running"}');
  else console.log('{}');
} else if (args[0] === 'exec') process.exit(0);
else process.exit(97);
`;
}

test('status --json emits one object and keeps absent diagnostics off stdout', () => {
  const context = fixture("if (process.argv[2] === 'ps') process.exit(0);");
  try {
    const result = run(['status', '--json'], context);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({ state: 'absent', ready: false });
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('status --json reports Docker errors on stderr with a failed exit', () => {
  const context = fixture("console.error('Cannot connect to the Docker daemon'); process.exit(1);");
  try {
    const result = run(['status', '--json'], context);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Cannot connect to the Docker daemon');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait rejects an invalid timeout before inspecting Docker', () => {
  const context = fixture('process.exit(99);');
  try {
    const result = run(['wait', '--timeout=-1'], context);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('non-negative number');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait bounds a hanging Docker check by its deadline', () => {
  const context = fixture('setTimeout(() => process.exit(0), 5000);');
  try {
    const started = Date.now();
    const result = run(['wait', '--timeout', '0.2'], context);
    expect(result.status).toBe(2);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.stderr).toContain('Timed out');
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});

test('wait succeeds and status prefers stored instance settings', () => {
  const context = fixture((directory) => readyDockerSource(agentProjectName(directory)));
  try {
    const waiting = run(['wait', '--timeout', '1'], context);
    expect(waiting.status).toBe(0);
    expect(waiting.stdout).toBe('');
    expect(waiting.stderr).toBe('');

    const result = run(['status', '--json', '--mode', 'module'], context);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      state: 'running', mode: 'project', agentMode: false, ready: true,
    });
  } finally {
    fs.rmSync(context.directory, { recursive: true, force: true });
  }
});
