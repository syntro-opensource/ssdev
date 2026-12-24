/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');
const agentProjectName = require('./docker/agentProjectName');

// Spawn the real CLI so parsing, package configuration and command wiring are tested together.
const cli = path.join(__dirname, 'cli.js');

test('shows CLI help', () => {
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('ssdev <command>');
  expect(result.stdout).toContain('ssdev run [container]');
});

test('passes options to the print command', () => {
  const result = spawnSync(process.execPath, [cli, 'print', '--image-host', 'example:latest'], { encoding: 'utf8' });

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('image: example:latest');
});

test('defaults to project mode and preserves the project bind mount', () => {
  const result = spawnSync(process.execPath, [cli, 'print'], { encoding: 'utf8' });

  expect(result.status).toBe(0);
  const compose = YAML.parse(result.stdout);
  expect(compose.services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.4-apache');
  expect(compose.services.host.volumes).toContain('${PWD}:/var/www/html'); // eslint-disable-line no-template-curly-in-string
});

test('loads module mode and package dependency dictionaries from package.json', () => {
  // A temporary package makes the printed Compose configuration independent of this repo.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-module-config-'));
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'module-test',
    ssdev: {
      mode: 'module',
      recipe: 'silverstripe/installer:^6',
      'module-deps': {
        'phpunit/phpunit': '^11',
        'dnadesign/silverstripe-elemental': '^6',
      },
    },
  }));

  try {
    const result = spawnSync(process.execPath, [cli, 'print'], { cwd: directory, encoding: 'utf8' });
    const compose = YAML.parse(result.stdout);

    expect(result.status).toBe(0);
    expect(compose.services.host.working_dir).toBe('/var/www/html');
    expect(compose.services.host.volumes).toContainEqual(expect.objectContaining({
      type: 'bind',
      source: fs.realpathSync(directory),
      target: '/workspace/module',
    }));
    expect(compose.services.host.volumes).toContainEqual({
      type: 'volume',
      source: 'module_data',
      target: '/var/www/html',
    });
    expect(compose.volumes).toHaveProperty('module_data');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('passes module-deps package names intact and reports Docker failures', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-module-command-'));
  const binDirectory = path.join(directory, 'bin');
  const captureFile = path.join(directory, 'docker-args.json');
  const dependencyMap = {
    'phpunit/phpunit': '^11',
    'dnadesign/silverstripe-elemental': '^6',
  };
  fs.mkdirSync(binDirectory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'module-command-test',
    ssdev: { mode: 'module', 'module-deps': dependencyMap, 'module-app': 'development/app' },
  }));
  // Discovery sees no containers; subsequent Docker calls are captured and can be made to fail.
  fs.writeFileSync(path.join(binDirectory, 'docker'), [
    '#!/usr/bin/env node',
    "if (process.argv[2] === 'ps') process.exit(0);",
    "require('fs').writeFileSync(process.env.SSDEV_DOCKER_ARGS, JSON.stringify(process.argv.slice(2)));",
    'process.exit(Number(process.env.SSDEV_DOCKER_EXIT || 0));',
  ].join('\n'), { mode: 0o755 });

  const env = {
    ...process.env,
    PATH: `${binDirectory}:${process.env.PATH}`,
    SSDEV_DOCKER_ARGS: captureFile,
  };

  try {
    const success = spawnSync(process.execPath, [cli, 'update-module-deps'], {
      cwd: directory,
      encoding: 'utf8',
      env,
    });
    const dockerArgs = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    const phpIndex = dockerArgs.indexOf('php');
    // Decode the payload passed to the PHP provisioning script, not the shell command text.
    const payload = JSON.parse(Buffer.from(dockerArgs[phpIndex + 3], 'base64').toString('utf8'));

    expect(success.status).toBe(0);
    expect(payload.action).toBe('update');
    expect(payload.recipe).toBe('silverstripe/installer:^6');
    expect(payload.moduleDeps).toEqual(dependencyMap);
    expect(payload.moduleApp).toBe('development/app');

    const failure = spawnSync(process.execPath, [cli, 'update-module-deps'], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...env, SSDEV_DOCKER_EXIT: '17' },
    });
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain('Docker Compose run failed with exit code 17');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('merges dotted CLI dependency overrides with package configuration', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-dotted-deps-'));
  const binDirectory = path.join(directory, 'bin');
  const captureFile = path.join(directory, 'docker-args.json');
  fs.mkdirSync(binDirectory);
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'dotted-deps-test',
    ssdev: {
      mode: 'module',
      'module-deps': { 'phpunit/phpunit': '^11', 'example/package': '^3' },
    },
  }));
  fs.writeFileSync(path.join(binDirectory, 'docker'), [
    '#!/usr/bin/env node',
    "if (process.argv[2] === 'ps') process.exit(0);",
    "require('fs').writeFileSync(process.env.SSDEV_DOCKER_ARGS, JSON.stringify(process.argv.slice(2)));",
  ].join('\n'), { mode: 0o755 });
  try {
    const result = spawnSync(process.execPath, [
      cli, 'update-module-deps', '--module-deps.example/package=^2',
    ], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDirectory}:${process.env.PATH}`,
        SSDEV_DOCKER_ARGS: captureFile,
      },
    });
    expect(result.status).toBe(0);
    const args = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    const payload = JSON.parse(Buffer.from(args[args.indexOf('php') + 3], 'base64').toString('utf8'));
    expect(payload.moduleDeps).toEqual({
      'phpunit/phpunit': '^11',
      'example/package': '^2',
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('update-module-deps is a no-op in project mode', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-project-mode-'));
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'project-test',
    ssdev: { mode: 'project', 'module-app': '/invalid/ignored' },
  }));

  try {
    const result = spawnSync(process.execPath, [cli, 'update-module-deps'], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...process.env, PATH: directory },
    });
    expect(result.status).toBe(0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects invalid module-app package configuration in module mode', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-invalid-module-app-'));
  try {
    [null, {}, [], 42].forEach((moduleApp) => {
      fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
        name: 'module-test',
        ssdev: { mode: 'module', 'module-app': moduleApp },
      }));
      [['update-module-deps'], ['run', '--', 'true']].forEach((command) => {
        const result = spawnSync(process.execPath, [cli, ...command], {
          cwd: directory,
          encoding: 'utf8',
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('ssdev.module-app');
      });
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects unknown options', () => {
  const result = spawnSync(process.execPath, [cli, 'print', '--unknown-option'], { encoding: 'utf8' });

  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/Unknown argument|Unbekannte Argumente/);
});

test('loads image configuration from package.json and applies CLI overrides', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-image-config-'));
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'image-config-test',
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
    const result = spawnSync(process.execPath, [
      cli, 'print', '--host-version', '8.4-apache', '--pi-version', 'development',
    ], { cwd: directory, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(YAML.parse(result.stdout).services.host.image).toBe('ghcr.io/syntro-opensource/ssdev-host:8.4-apache');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('keeps a legacy tagged Docker Hub host from package.json without a host-version', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-legacy-image-'));
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'legacy-image-test',
    ssdev: { 'image-host': 'syntrocontainer/silverstripe-dev:8.3-apache' },
  }));

  try {
    const result = spawnSync(process.execPath, [cli, 'print'], { cwd: directory, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(YAML.parse(result.stdout).services.host.image).toBe('syntrocontainer/silverstripe-dev:8.3-apache');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects conflicting tagged host and host-version configuration', () => {
  const result = spawnSync(process.execPath, [
    cli, 'print', '--image-host', 'example/host:8.3-apache', '--host-version', '8.4-apache',
  ], { encoding: 'utf8' });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Remove the tag from image-host');
});

describe('run and exec command proxying', () => {
  let directory;
  let env;
  let captureFile;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-command-proxy-'));
    const binDirectory = path.join(directory, 'bin');
    captureFile = path.join(directory, 'docker-calls.jsonl');
    fs.mkdirSync(binDirectory);
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'command-proxy-test' }));
    fs.writeFileSync(path.join(binDirectory, 'docker'), [
      '#!/usr/bin/env node',
      "const fs = require('fs');",
      "if (process.argv[2] === 'ps') {",
      "  if (process.env.SSDEV_RUNNING) console.log(process.env.SSDEV_RUNNING + '\\thost\\t' + process.env.SSDEV_RUNNING + '\\t' + process.cwd());",
      '  process.exit(0);',
      '}',
      'const args = process.argv.slice(2);',
      "const provisioning = args.includes('php') && args.includes('--no-deps');",
      "fs.appendFileSync(process.env.SSDEV_DOCKER_CALLS, JSON.stringify(args) + '\\n');",
      'if (provisioning) {',
      "  fs.writeFileSync(process.env.SSDEV_DOCKER_CALLS + '.stdin', fs.readFileSync(0, 'utf8'));",
      '  process.exit(Number(process.env.SSDEV_PROVISION_EXIT || 0));',
      '}',
      "process.stdout.write('child stdout: ' + fs.readFileSync(0, 'utf8'));",
      "process.stderr.write('child stderr\\n');",
      'if (process.env.SSDEV_SIGNAL) process.kill(process.pid, process.env.SSDEV_SIGNAL);',
      'else process.exit(Number(process.env.SSDEV_DOCKER_EXIT || 0));',
    ].join('\n'), { mode: 0o755 });
    env = {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH}`,
      SSDEV_DOCKER_CALLS: captureFile,
      SSDEV_RUNNING: agentProjectName(directory),
    };
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  ['run', 'exec'].forEach((command) => {
    [0, 17, 127].forEach((exitCode) => {
      test(`${command} forwards streams and exit status ${exitCode}`, () => {
        const result = spawnSync(process.execPath, [cli, command, 'database', '--', 'example', 'argument with spaces', '--flag'], {
          cwd: directory,
          encoding: 'utf8',
          input: 'child stdin\n',
          env: { ...env, SSDEV_DOCKER_EXIT: String(exitCode) },
        });
        const calls = fs.readFileSync(captureFile, 'utf8').trim().split('\n').map(JSON.parse);
        const args = calls[0];

        expect(result.status).toBe(exitCode);
        expect(result.signal).toBeNull();
        expect(result.stdout).toBe('child stdout: child stdin\n');
        expect(result.stderr).toBe('child stderr\n');
        expect(calls).toHaveLength(1);
        expect(args.slice(args.indexOf(command))).toEqual([
          command, ...(command === 'run' ? ['--rm'] : []), 'database', 'example', 'argument with spaces', '--flag',
        ]);
        // Temporary Compose files must be cleaned up before returning the child's status.
        const configFiles = args.flatMap((arg, index) => (arg === '-f' ? [args[index + 1]] : []));
        expect(configFiles.length).toBeGreaterThan(0);
        configFiles.forEach((file) => expect(fs.existsSync(file)).toBe(false));
      });
    });

    test(`${command} forwards signal termination`, () => {
      const result = spawnSync(process.execPath, [cli, command, '--', 'example'], {
        cwd: directory,
        encoding: 'utf8',
        input: '',
        env: { ...env, SSDEV_SIGNAL: 'SIGTERM' },
      });
      const args = JSON.parse(fs.readFileSync(captureFile, 'utf8').trim());

      expect(result.status).toBeNull();
      expect(result.signal).toBe('SIGTERM');
      expect(result.stdout).toBe('child stdout: ');
      expect(result.stderr).toBe('child stderr\n');
      args.forEach((arg, index) => {
        if (arg === '-f') expect(fs.existsSync(args[index + 1])).toBe(false);
      });
    });
  });

  test('waits for delayed signal delivery before exiting', () => {
    const preload = path.join(directory, 'delay-signal.js');
    fs.writeFileSync(preload, [
      'const kill = process.kill;',
      'let delayed = false;',
      'process.kill = function (pid, signal) {',
      '  if (!delayed && pid === process.pid && signal === "SIGTERM") {',
      '    delayed = true;',
      '    setTimeout(() => kill.call(process, pid, signal), 50).unref();',
      '    return true;',
      '  }',
      '  return kill.call(process, pid, signal);',
      '};',
    ].join('\n'));

    const result = spawnSync(process.execPath, ['--require', preload, cli, 'exec', '--', 'example'], {
      cwd: directory,
      encoding: 'utf8',
      input: '',
      env: { ...env, SSDEV_SIGNAL: 'SIGTERM' },
    });

    expect(result.status).toBeNull();
    expect(result.signal).toBe('SIGTERM');
  });

  test('preserves piped input for the requested command after module provisioning', () => {
    const result = spawnSync(process.execPath, [cli, 'run', '--mode', 'module', '--', 'example'], {
      cwd: directory,
      encoding: 'utf8',
      input: 'child stdin\n',
      env,
    });
    const calls = fs.readFileSync(captureFile, 'utf8').trim().split('\n').map(JSON.parse);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('child stdout: child stdin\n');
    expect(result.stderr).toBe('child stderr\n');
    expect(fs.readFileSync(`${captureFile}.stdin`, 'utf8')).toBe('');
    expect(calls).toHaveLength(2);
  });

  test('proxies a failing command after successful module provisioning', () => {
    const result = spawnSync(process.execPath, [cli, 'run', '--mode', 'module', '--', 'example'], {
      cwd: directory,
      encoding: 'utf8',
      input: 'child stdin\n',
      env: { ...env, SSDEV_DOCKER_EXIT: '17' },
    });
    const calls = fs.readFileSync(captureFile, 'utf8').trim().split('\n').map(JSON.parse);

    expect(result.status).toBe(17);
    expect(result.stdout).toBe('child stdout: child stdin\n');
    expect(result.stderr).toBe('child stderr\n');
    expect(calls).toHaveLength(2);
  });

  test('reports provisioning failure without running the requested command', () => {
    const result = spawnSync(process.execPath, [cli, 'run', '--mode', 'module', '--', 'example'], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...env, SSDEV_PROVISION_EXIT: '17' },
    });
    const calls = fs.readFileSync(captureFile, 'utf8').trim().split('\n').map(JSON.parse);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Docker Compose run failed with exit code 17');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('php');
    expect(calls[0]).not.toContain('example');
  });

  test('reports a missing running instance for exec', () => {
    const result = spawnSync(process.execPath, [cli, 'exec', '--', 'example'], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...env, SSDEV_RUNNING: '' },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('No running ssdev instance');
    expect(fs.existsSync(captureFile)).toBe(false);
  });
});
