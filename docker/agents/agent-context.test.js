/* eslint-env jest */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { renderContext, assertSafeUrl } = require('./agent-context');

const script = path.join(__dirname, 'agent-context.js');

function envFor(mode, overrides = {}) {
  return {
    SSDEV_MODE: mode,
    SSDEV_PROJECT_DIR: mode === 'module' ? '/workspace/module' : '/var/www/html',
    SSDEV_APP_DIR: '/var/www/html',
    SSDEV_VENDOR_DIR: '/var/www/html/vendor',
    SSDEV_BIN_DIR: '/var/www/html/vendor/bin',
    SSDEV_APP_URL: 'http://host',
    ...overrides,
  };
}

test('renders project context from effective values', () => {
  const out = renderContext(envFor('project'));
  expect(out).toContain('SSDEV_MODE=project');
  expect(out).toContain('SSDEV_PROJECT_DIR=/var/www/html');
  expect(out).toContain('SSDEV_APP_URL=http://host');
  expect(out).toContain('"$SSDEV_BIN_DIR/phpunit"');
  expect(out).toContain('ssdev exec -- composer show');
  expect(out).not.toContain('ssdev.module-deps');
  expect(out).not.toContain('update-module-deps');
});

test('renders module context distinguishing checkout from application', () => {
  const out = renderContext(envFor('module', { SSDEV_APP_URL: 'http://host:8080' }));
  expect(out).toContain('SSDEV_MODE=module');
  expect(out).toContain('SSDEV_PROJECT_DIR=/workspace/module');
  expect(out).toContain('SSDEV_APP_URL=http://host:8080');
  expect(out).toContain('Make module source code changes within /workspace/module');
  expect(out).toContain('Avoid modifying generated');
  expect(out).toContain('ssdev update-module-deps');
  expect(out).toContain('Only when requested');
  expect(out).toContain('ssdev exec -- vendor/bin/phpunit "$SSDEV_PROJECT_DIR/tests"');
});

test.each(['project', 'module'])('both modes include browser example and limitations (%s)', (mode) => {
  const out = renderContext(envFor(mode));
  expect(out).toContain('playwright screenshot --browser chromium "$SSDEV_APP_URL" /tmp/application.png');
  expect(out).toContain('`localhost` refers to the agent container itself');
  expect(out).toContain('Docker and Docker Compose are unavailable');
});

test('never leaks unrelated environment values', () => {
  const out = renderContext(envFor('project', { SS_DATABASE_PASSWORD: 'synthetic-secret', API_KEY: 'synthetic-secret' }));
  expect(out).not.toContain('synthetic-secret');
});

test.each([
  'http://user:pass@host',
  'http://host/?token=synthetic-secret',
  'http://host/?access_token=synthetic-secret',
  'http://host/?access_key=synthetic-secret',
  'http://host/?private_key=synthetic-secret',
  'http://host/?signature=synthetic-secret',
  'http://host/?bearer=synthetic-secret',
  'http://host/?pwd=synthetic-secret',
  'http://host/?jwt=synthetic-secret',
  'http://host/?cookie=synthetic-secret',
  'http:///?foo=bar',
  'ftp://host',
  'not a URL',
])('rejects unsafe SSDEV_APP_URL %s', (value) => {
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: value }))).toThrow();
});

test('rejects missing or invalid mode and relative paths', () => {
  expect(() => renderContext(envFor('project', { SSDEV_MODE: 'weird' }))).toThrow('SSDEV_MODE');
  const missing = envFor('project');
  delete missing.SSDEV_APP_DIR;
  expect(() => renderContext(missing)).toThrow('SSDEV_APP_DIR');
  expect(() => renderContext(envFor('project', { SSDEV_APP_DIR: 'relative' }))).toThrow('absolute');
});

test('assertSafeUrl accepts plain http URLs', () => {
  expect(() => assertSafeUrl('http://host:8080/base')).not.toThrow();
});

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-agent-context-')));
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  const app = path.join(root, 'app');
  const bin = path.join(root, 'bin');
  [home, project, app, bin].forEach((d) => fs.mkdirSync(d, { recursive: true }));
  ['pi', 'copilot', 'opencode'].forEach((name) => {
    const stub = path.join(bin, name);
    fs.writeFileSync(stub, '#!/usr/bin/env node\nconst fs=require(\'fs\');fs.writeFileSync(process.env.SSDEV_TEST_RECORD, JSON.stringify({\n  argv: process.argv.slice(2), dirs: process.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS || null,\n}));\nprocess.exit(Number(process.env.SSDEV_TEST_EXIT || 0));\n');
    fs.chmodSync(stub, 0o755);
  });
  return {
    root, home, project, app, bin, record: path.join(root, 'record.json'),
  };
}

function runEntrypoint(fixture, agent, args, overrides = {}) {
  const env = {
    PATH: `${fixture.bin}:${process.env.PATH}`,
    HOME: fixture.home,
    SSDEV_TEST_RECORD: fixture.record,
    SSDEV_MODE: 'module',
    SSDEV_PROJECT_DIR: fixture.project,
    SSDEV_APP_DIR: fixture.app,
    SSDEV_VENDOR_DIR: path.join(fixture.app, 'vendor'),
    SSDEV_BIN_DIR: path.join(fixture.app, 'vendor', 'bin'),
    SSDEV_APP_URL: 'http://host',
    ...overrides,
  };
  return spawnSync(process.execPath, [script, agent, ...args], { env, encoding: 'utf8' });
}

function recordOf(fixture) {
  return JSON.parse(fs.readFileSync(fixture.record, 'utf8'));
}

test('pi receives --append-system-prompt exactly once, user args preserved', () => {
  const f = setup();
  const result = runEntrypoint(f, 'pi', ['--print', 'hello']);
  expect(result.status).toBe(0);
  const rec = recordOf(f);
  expect(rec.argv.filter((a) => a === '--append-system-prompt')).toHaveLength(1);
  const file = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(file).toBe(path.join(f.home, '.ssdev-context', 'context.md'));
  expect(rec.argv.slice(-2)).toEqual(['--print', 'hello']);
  expect(fs.readFileSync(file, 'utf8')).toContain(`SSDEV_PROJECT_DIR=${f.project}`);
  expect(fs.existsSync(path.join(f.project, '.ssdev-context'))).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot writes user-level copilot-instructions.md, preserving existing content once', () => {
  const f = setup();
  const copilotDir = path.join(f.home, '.copilot');
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.writeFileSync(path.join(copilotDir, 'copilot-instructions.md'), '# User instructions\n');
  expect(runEntrypoint(f, 'copilot', []).status).toBe(0);
  expect(runEntrypoint(f, 'copilot', []).status).toBe(0);
  const content = fs.readFileSync(path.join(copilotDir, 'copilot-instructions.md'), 'utf8');
  expect(content).toContain('# User instructions');
  expect(content.match(/# ssdev Development Environment/g)).toHaveLength(1);
  expect(content).toContain('SSDEV_MODE=module');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot creates copilot-instructions.md when absent', () => {
  const f = setup();
  expect(runEntrypoint(f, 'copilot', []).status).toBe(0);
  expect(fs.readFileSync(path.join(f.home, '.copilot', 'copilot-instructions.md'), 'utf8')).toContain('SSDEV_MODE=module');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('opencode merges instructions into existing config without losing keys, idempotently', () => {
  const f = setup();
  const configDir = path.join(f.home, '.config', 'opencode');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'opencode.json'), JSON.stringify({ theme: 'dark', instructions: ['/user/instructions.md'] }));
  expect(runEntrypoint(f, 'opencode', ['run', 'hi']).status).toBe(0);
  expect(runEntrypoint(f, 'opencode', ['run', 'hi']).status).toBe(0);
  const config = JSON.parse(fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8'));
  expect(config.theme).toBe('dark');
  expect(config.instructions).toEqual(['/user/instructions.md', path.join(f.home, '.ssdev-context', 'context.md')]);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('invalid existing opencode config blocks the agent instead of overwriting', () => {
  const f = setup();
  const configDir = path.join(f.home, '.config', 'opencode');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'opencode.json'), '{broken');
  const result = runEntrypoint(f, 'opencode', ['run', 'hi']);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('not valid JSON');
  expect(fs.existsSync(f.record)).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('unsafe SSDEV_APP_URL blocks the agent before exec', () => {
  const f = setup();
  const result = runEntrypoint(f, 'pi', [], { SSDEV_APP_URL: 'http://user:pass@host' });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('credentials');
  expect(fs.existsSync(f.record)).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('symlinked HOME inside the project dir is refused', () => {
  const f = setup();
  const alias = path.join(f.root, 'home-alias');
  fs.symlinkSync(path.join(f.project, 'home'), alias);
  fs.mkdirSync(path.join(f.project, 'home'), { recursive: true });
  const result = runEntrypoint(f, 'pi', [], { HOME: alias });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('inside SSDEV_PROJECT_DIR');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('agent exit code propagates', () => {
  const f = setup();
  expect(runEntrypoint(f, 'pi', [], { SSDEV_TEST_EXIT: '23' }).status).toBe(23);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('fragment tokens are rejected and errors never echo the URL', () => {
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/#token=synthetic-secret' }))).toThrow();
  const f = setup();
  const result = runEntrypoint(f, 'pi', [], { SSDEV_APP_URL: 'http://user:synthetic-secret@host' });
  expect(result.status).not.toBe(0);
  expect(result.stderr).not.toContain('synthetic-secret');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('opencode string instructions are preserved and an existing entry is not rewritten', () => {
  const f = setup();
  const configDir = path.join(f.home, '.config', 'opencode');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'opencode.json'), JSON.stringify({ instructions: '/user/instructions.md' }));
  expect(runEntrypoint(f, 'opencode', []).status).toBe(0);
  const config = JSON.parse(fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8'));
  expect(config.instructions).toEqual(['/user/instructions.md', path.join(f.home, '.ssdev-context', 'context.md')]);
  const before = fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8');
  expect(runEntrypoint(f, 'opencode', []).status).toBe(0);
  expect(fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8')).toBe(before);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('symlinked context file or parent directory is refused', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.home, '.ssdev-context'), { recursive: true });
  const victim = path.join(f.project, 'victim.md');
  fs.writeFileSync(victim, 'original');
  fs.symlinkSync(victim, path.join(f.home, '.ssdev-context', 'context.md'));
  const result = runEntrypoint(f, 'pi', []);
  expect(result.status).not.toBe(0);
  expect(fs.readFileSync(victim, 'utf8')).toBe('original');
  fs.rmSync(f.root, { recursive: true, force: true });

  const g = setup();
  fs.symlinkSync(g.project, path.join(g.home, '.ssdev-context'));
  expect(runEntrypoint(g, 'pi', []).status).not.toBe(0);
  expect(fs.existsSync(path.join(g.project, 'context.md'))).toBe(false);
  fs.rmSync(g.root, { recursive: true, force: true });
});

test('project mode entrypoint delivers pi context once', () => {
  const f = setup();
  const result = runEntrypoint(f, 'pi', [], {
    SSDEV_MODE: 'project',
    SSDEV_PROJECT_DIR: f.app,
    SSDEV_APP_DIR: f.app,
    SSDEV_VENDOR_DIR: path.join(f.app, 'vendor'),
    SSDEV_BIN_DIR: path.join(f.app, 'vendor', 'bin'),
  });
  expect(result.status).toBe(0);
  expect(fs.readFileSync(path.join(f.home, '.ssdev-context', 'context.md'), 'utf8')).toContain('SSDEV_MODE=project');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('user-supplied --append-system-prompt survives alongside the ssdev one', () => {
  const f = setup();
  expect(runEntrypoint(f, 'pi', ['--append-system-prompt', 'user text', '--print', 'hi']).status).toBe(0);
  const rec = recordOf(f);
  expect(rec.argv.filter((a) => a === '--append-system-prompt')).toHaveLength(2);
  expect(rec.argv).toContain('user text');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('trusted project APPEND_SYSTEM.md is merged into the pi flag file', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
  expect(runEntrypoint(f, 'pi', []).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  const content = fs.readFileSync(flagFile, 'utf8');
  expect(content).toContain('PROJECT-APPEND-MARKER-214');
  expect(content).toContain('# ssdev Development Environment');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('merged pi file symlink is refused', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
  const victim = path.join(f.project, 'victim.md');
  fs.writeFileSync(victim, 'original');
  fs.mkdirSync(path.join(f.home, '.ssdev-context'), { recursive: true });
  fs.symlinkSync(victim, path.join(f.home, '.ssdev-context', 'context-merged.md'));
  expect(runEntrypoint(f, 'pi', []).status).not.toBe(0);
  expect(fs.readFileSync(victim, 'utf8')).toBe('original');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test.each([
  ['trust.json exact', (f) => {
    const agentDir = path.join(f.home, '.pi', 'agent');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'trust.json'), JSON.stringify({ [f.project]: true }));
    return {};
  }],
  ['trust.json parent', (f) => {
    const agentDir = path.join(f.home, '.pi', 'agent');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'trust.json'), JSON.stringify({ [f.root]: true }));
    return {};
  }],
  ['--approve', () => ({})],
  ['PI_CODING_AGENT_DIR', (f) => {
    const agentDir = path.join(f.root, 'custom-agent');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
    return { PI_CODING_AGENT_DIR: agentDir };
  }],
])('pi trust via %s merges project append file', (name, arrange) => {
  const fixture = setup();
  fs.mkdirSync(path.join(fixture.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(fixture.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  const overrides = arrange(fixture);
  const args = name === '--approve' ? ['--approve'] : [];
  expect(runEntrypoint(fixture, 'pi', args, overrides).status).toBe(0);
  const rec = recordOf(fixture);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(fixture.root, { recursive: true, force: true });
});

test('untrusted project APPEND_SYSTEM.md is not merged', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  expect(runEntrypoint(f, 'pi', []).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).not.toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot block refreshes when SSDEV values change', () => {
  const f = setup();
  expect(runEntrypoint(f, 'copilot', []).status).toBe(0);
  expect(runEntrypoint(f, 'copilot', [], { SSDEV_APP_URL: 'http://host:9999' }).status).toBe(0);
  const content = fs.readFileSync(path.join(f.home, '.copilot', 'copilot-instructions.md'), 'utf8');
  expect(content.match(/# ssdev Development Environment/g)).toHaveLength(1);
  expect(content).toContain('SSDEV_APP_URL=http://host:9999');
  expect(content).not.toContain('SSDEV_APP_URL=http://host\n');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot refuses COPILOT_HOME inside the project and symlinked .copilot', () => {
  const f = setup();
  expect(runEntrypoint(f, 'copilot', [], { COPILOT_HOME: f.project }).status).not.toBe(0);
  expect(fs.existsSync(path.join(f.project, '.copilot'))).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });

  const g = setup();
  const target = path.join(g.project, 'config-target');
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(g.home, '.copilot'));
  expect(runEntrypoint(g, 'copilot', []).status).not.toBe(0);
  expect(fs.existsSync(path.join(target, 'copilot-instructions.md'))).toBe(false);
  fs.rmSync(g.root, { recursive: true, force: true });
});

test('encoded fragment token is rejected', () => {
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/#%74oken=synthetic-secret' }))).toThrow();
});

test('copilot header-only legacy file still gets a managed block', () => {
  const f = setup();
  const copilotDir = path.join(f.home, '.copilot');
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.writeFileSync(path.join(copilotDir, 'copilot-instructions.md'), '# ssdev Development Environment\n\nstale\n');
  expect(runEntrypoint(f, 'copilot', []).status).toBe(0);
  const content = fs.readFileSync(path.join(copilotDir, 'copilot-instructions.md'), 'utf8');
  expect(content).toContain('<!-- ssdev-context:start -->');
  expect(content).toContain('SSDEV_MODE=module');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot malformed markers fail before exec', () => {
  const f = setup();
  const copilotDir = path.join(f.home, '.copilot');
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.writeFileSync(path.join(copilotDir, 'copilot-instructions.md'), '<!-- ssdev-context:end -->\n<!-- ssdev-context:start -->\n');
  expect(runEntrypoint(f, 'copilot', []).status).not.toBe(0);
  expect(fs.existsSync(f.record)).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot refresh survives $ patterns in values', () => {
  const f = setup();
  expect(runEntrypoint(f, 'copilot', [], { SSDEV_APP_URL: 'http://host/$&' }).status).toBe(0);
  expect(runEntrypoint(f, 'copilot', [], { SSDEV_APP_URL: 'http://host/$&' }).status).toBe(0);
  const content = fs.readFileSync(path.join(f.home, '.copilot', 'copilot-instructions.md'), 'utf8');
  expect(content.match(/# ssdev Development Environment/g)).toHaveLength(1);
  expect(content).toContain('SSDEV_APP_URL=http://host/$&');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot leaves COPILOT_CUSTOM_INSTRUCTIONS_DIRS untouched', () => {
  const f = setup();
  expect(runEntrypoint(f, 'copilot', [], { COPILOT_CUSTOM_INSTRUCTIONS_DIRS: '/user/instructions' }).status).toBe(0);
  expect(recordOf(f).dirs).toBe('/user/instructions');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('pi merges global APPEND_SYSTEM.md when no trusted project file', () => {
  const f = setup();
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'APPEND_SYSTEM.md'), 'GLOBAL-APPEND-MARKER-214');
  expect(runEntrypoint(f, 'pi', []).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).toContain('GLOBAL-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('pi --no-approve beats defaultProjectTrust always', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
  expect(runEntrypoint(f, 'pi', ['--no-approve']).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).not.toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('pi closest trust decision wins over parent', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'trust.json'), JSON.stringify({ [f.root]: true, [f.project]: false }));
  expect(runEntrypoint(f, 'pi', []).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).not.toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('dangling OpenCode config symlink is refused', () => {
  const f = setup();
  const configDir = path.join(f.home, '.config', 'opencode');
  fs.mkdirSync(configDir, { recursive: true });
  fs.symlinkSync(path.join(f.project, 'victim.json'), path.join(configDir, 'opencode.json'));
  expect(runEntrypoint(f, 'opencode', []).status).not.toBe(0);
  expect(fs.existsSync(path.join(f.project, 'victim.json'))).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('opencode honours OPENCODE_CONFIG_DIR', () => {
  const f = setup();
  const configDir = path.join(f.root, 'oc-config');
  expect(runEntrypoint(f, 'opencode', [], { OPENCODE_CONFIG_DIR: configDir }).status).toBe(0);
  const config = JSON.parse(fs.readFileSync(path.join(configDir, 'opencode.json'), 'utf8'));
  expect(config.instructions).toEqual([path.join(f.home, '.ssdev-context', 'context.md')]);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('nested OPENCODE_CONFIG_DIR alias into the project is refused before mkdir', () => {
  const f = setup();
  const alias = path.join(f.root, 'alias');
  fs.symlinkSync(f.project, alias);
  expect(runEntrypoint(f, 'opencode', [], { OPENCODE_CONFIG_DIR: path.join(alias, 'sub', 'opencode') }).status).not.toBe(0);
  expect(fs.existsSync(path.join(f.project, 'sub'))).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('path tokens in SSDEV_APP_URL are rejected', () => {
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/access_token=synthetic-secret' }))).toThrow();
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/base' }))).not.toThrow();
});

test('pi merge preserves existing file whitespace', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), '  indented\nline  \n');
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
  expect(runEntrypoint(f, 'pi', []).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).toContain('  indented\nline  \n');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('copilot honours COPILOT_HOME', () => {
  const f = setup();
  const copilotHome = path.join(f.root, 'copilot-home');
  expect(runEntrypoint(f, 'copilot', [], { COPILOT_HOME: copilotHome }).status).toBe(0);
  expect(fs.readFileSync(path.join(copilotHome, 'copilot-instructions.md'), 'utf8')).toContain('SSDEV_MODE=module');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('dangling symlinks are refused before any directory is created', () => {
  const f = setup();
  fs.symlinkSync(path.join(f.project, 'missing-target'), path.join(f.home, '.ssdev-context'));
  expect(runEntrypoint(f, 'pi', []).status).not.toBe(0);
  expect(fs.existsSync(path.join(f.project, 'missing-target'))).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });

  const g = setup();
  fs.symlinkSync(path.join(g.project, 'missing-config'), path.join(g.home, '.config'));
  expect(runEntrypoint(g, 'opencode', []).status).not.toBe(0);
  expect(fs.existsSync(path.join(g.project, 'missing-config'))).toBe(false);
  fs.rmSync(g.root, { recursive: true, force: true });

  const h = setup();
  const target = path.join(h.project, 'config-target');
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(h.home, '.config'));
  expect(runEntrypoint(h, 'opencode', []).status).not.toBe(0);
  expect(fs.existsSync(path.join(target, 'opencode'))).toBe(false);
  fs.rmSync(h.root, { recursive: true, force: true });
});

test('opencode honours XDG_CONFIG_HOME and rejects non-string/non-array instructions', () => {
  const f = setup();
  const xdg = path.join(f.root, 'xdg');
  fs.mkdirSync(xdg, { recursive: true });
  expect(runEntrypoint(f, 'opencode', [], { XDG_CONFIG_HOME: xdg }).status).toBe(0);
  const config = JSON.parse(fs.readFileSync(path.join(xdg, 'opencode', 'opencode.json'), 'utf8'));
  expect(config.instructions).toEqual([path.join(f.home, '.ssdev-context', 'context.md')]);
  fs.rmSync(f.root, { recursive: true, force: true });

  const g = setup();
  const configDir = path.join(g.home, '.config', 'opencode');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, 'opencode.json'), JSON.stringify({ instructions: 42 }));
  expect(runEntrypoint(g, 'opencode', []).status).not.toBe(0);
  fs.rmSync(g.root, { recursive: true, force: true });
});

function projectOverrides(f) {
  return {
    SSDEV_MODE: 'project',
    SSDEV_PROJECT_DIR: f.app,
    SSDEV_APP_DIR: f.app,
    SSDEV_VENDOR_DIR: path.join(f.app, 'vendor'),
    SSDEV_BIN_DIR: path.join(f.app, 'vendor', 'bin'),
  };
}

test.each(['copilot', 'opencode'])('%s project mode delivers exactly once', (agent) => {
  const f = setup();
  expect(runEntrypoint(f, agent, [], projectOverrides(f)).status).toBe(0);
  if (agent === 'copilot') {
    expect(fs.readFileSync(path.join(f.home, '.copilot', 'copilot-instructions.md'), 'utf8')).toContain('SSDEV_MODE=project');
  } else {
    const config = JSON.parse(fs.readFileSync(path.join(f.home, '.config', 'opencode', 'opencode.json'), 'utf8'));
    expect(config.instructions).toEqual([path.join(f.home, '.ssdev-context', 'context.md')]);
  }
  expect(fs.readFileSync(path.join(f.home, '.ssdev-context', 'context.md'), 'utf8')).toContain('SSDEV_MODE=project');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('skill contents are never embedded in the generated context', () => {
  const f = setup();
  fs.writeFileSync(path.join(f.project, 'SKILL.md'), 'SKILL-MARKER-214');
  expect(runEntrypoint(f, 'pi', []).status).toBe(0);
  expect(fs.readFileSync(path.join(f.home, '.ssdev-context', 'context.md'), 'utf8')).not.toContain('SKILL-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('concurrent homes produce isolated contexts', () => {
  const a = setup();
  const b = setup();
  expect(runEntrypoint(a, 'pi', []).status).toBe(0);
  expect(runEntrypoint(b, 'pi', [], { SSDEV_APP_URL: 'http://host:9999' }).status).toBe(0);
  expect(fs.readFileSync(path.join(a.home, '.ssdev-context', 'context.md'), 'utf8')).toContain('SSDEV_APP_URL=http://host\n');
  expect(fs.readFileSync(path.join(b.home, '.ssdev-context', 'context.md'), 'utf8')).toContain('SSDEV_APP_URL=http://host:9999');
  fs.rmSync(a.root, { recursive: true, force: true });
  fs.rmSync(b.root, { recursive: true, force: true });
});

test('agent signal is re-raised by the entrypoint', () => {
  const f = setup();
  fs.writeFileSync(path.join(f.bin, 'pi'), '#!/usr/bin/env node\nprocess.kill(process.pid, \'SIGTERM\');\n');
  fs.chmodSync(path.join(f.bin, 'pi'), 0o755);
  const result = runEntrypoint(f, 'pi', []);
  expect(result.signal).toBe('SIGTERM');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('pi --append-system-prompt value is not read as --approve', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  expect(runEntrypoint(f, 'pi', ['--append-system-prompt', '--approve']).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).not.toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('pi -na alias beats defaultProjectTrust always', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  const agentDir = path.join(f.home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
  expect(runEntrypoint(f, 'pi', ['-na']).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).not.toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('pi -a alias merges trusted project append file', () => {
  const f = setup();
  fs.mkdirSync(path.join(f.project, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(f.project, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT-APPEND-MARKER-214');
  expect(runEntrypoint(f, 'pi', ['-a']).status).toBe(0);
  const rec = recordOf(f);
  const flagFile = rec.argv[rec.argv.indexOf('--append-system-prompt') + 1];
  expect(fs.readFileSync(flagFile, 'utf8')).toContain('PROJECT-APPEND-MARKER-214');
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('percent-encoded credential-like URL path is rejected', () => {
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/%74oken=synthetic-secret' }))).toThrow();
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/%zz' }))).toThrow();
});

test('root project dir contains home context dir and is refused', () => {
  const f = setup();
  const result = runEntrypoint(f, 'pi', [], { SSDEV_PROJECT_DIR: path.parse(f.home).root });
  expect(result.status).not.toBe(0);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('relative OPENCODE_CONFIG_DIR is refused before exec', () => {
  const f = setup();
  expect(runEntrypoint(f, 'opencode', [], { OPENCODE_CONFIG_DIR: 'relative/opencode' }).status).not.toBe(0);
  expect(fs.existsSync(f.record)).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('dot-segment URL hiding credential-like path is rejected', () => {
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/access_token=synthetic-secret/../safe' }))).toThrow();
  expect(() => renderContext(envFor('project', { SSDEV_APP_URL: 'http://host/%74oken=synthetic-secret/../safe' }))).toThrow();
});

test('nonexistent SSDEV_PROJECT_DIR is refused before exec', () => {
  const f = setup();
  expect(runEntrypoint(f, 'pi', [], { SSDEV_PROJECT_DIR: path.join(f.root, 'missing') }).status).not.toBe(0);
  expect(fs.existsSync(f.record)).toBe(false);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('SIGTERM to the entrypoint is forwarded to the agent', async () => {
  const f = setup();
  fs.writeFileSync(path.join(f.bin, 'pi'), '#!/usr/bin/env node\nprocess.on(\'SIGTERM\', () => { require(\'fs\').writeFileSync(process.env.SSDEV_TEST_RECORD, \'forwarded\'); process.exit(0); }); setTimeout(() => {}, 30000);\n');
  fs.chmodSync(path.join(f.bin, 'pi'), 0o755);
  const env = {
    PATH: `${f.bin}:${process.env.PATH}`,
    HOME: f.home,
    SSDEV_TEST_RECORD: f.record,
    SSDEV_MODE: 'module',
    SSDEV_PROJECT_DIR: f.project,
    SSDEV_APP_DIR: f.app,
    SSDEV_VENDOR_DIR: path.join(f.app, 'vendor'),
    SSDEV_BIN_DIR: path.join(f.app, 'vendor', 'bin'),
    SSDEV_APP_URL: 'http://host',
  };
  const child = spawn(process.execPath, [script, 'pi', []], { env });
  await new Promise((resolve) => { setTimeout(resolve, 500); });
  child.kill('SIGTERM');
  await new Promise((resolve) => { child.on('exit', resolve); });
  expect(fs.readFileSync(f.record, 'utf8')).toBe('forwarded');
  fs.rmSync(f.root, { recursive: true, force: true });
});
