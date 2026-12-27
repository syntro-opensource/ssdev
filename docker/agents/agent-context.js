const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const AGENTS = new Set(['pi', 'copilot', 'opencode']);
const REQUIRED = [
  'SSDEV_MODE', 'SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR',
  'SSDEV_VENDOR_DIR', 'SSDEV_BIN_DIR', 'SSDEV_APP_URL',
];

function fail(message) {
  process.stderr.write(`ssdev: ${message}\n`);
  process.exit(1);
}

function assertSafeUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch (error) { // eslint-disable-line no-unused-vars
    throw new Error('SSDEV_APP_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('SSDEV_APP_URL must be an HTTP(S) URL');
  }
  if (!url.hostname) throw new Error('SSDEV_APP_URL must have a hostname');
  if (url.username || url.password) {
    throw new Error('SSDEV_APP_URL must not contain embedded credentials');
  }
  if (url.search || url.hash) {
    throw new Error('SSDEV_APP_URL must not contain query or fragment components');
  }
  const decodeSegments = (p) => p.split('/').map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch (error) { // eslint-disable-line no-unused-vars
      throw new Error('SSDEV_APP_URL path contains invalid percent-encoding');
    }
  }).join('/');
  // Check both the normalized pathname and the raw path: URL parsing drops
  // dot segments, so a credential-like segment before `/../` would hide.
  const rawPath = value.split(/[?#]/)[0].replace(/^[^/]*\/\//, '').split('/').slice(1).join('/');
  [url.pathname, `/${rawPath}`].forEach((p) => {
    if (/token|secret|password|passwd|pwd|pass|api[-_]?key|access[-_]?key|private[-_]?key|signature|bearer|session|credential|auth|jwt|cookie|hmac|refresh/i.test(decodeSegments(p))) {
      throw new Error('SSDEV_APP_URL path must not contain credential-like components');
    }
  });
}

function readEnv(env) {
  const values = {};
  REQUIRED.forEach((key) => {
    const value = env[key];
    if (!value) throw new Error(`${key} is not set; cannot generate ssdev context`);
    values[key] = value;
  });
  if (values.SSDEV_MODE !== 'project' && values.SSDEV_MODE !== 'module') {
    throw new Error("SSDEV_MODE must be either 'project' or 'module'");
  }
  ['SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR', 'SSDEV_VENDOR_DIR', 'SSDEV_BIN_DIR'].forEach((key) => {
    if (!path.isAbsolute(values[key])) throw new Error(`${key} must be an absolute path`);
  });
  assertSafeUrl(values.SSDEV_APP_URL);
  return values;
}

function renderContext(env) {
  const v = readEnv(env);
  const project = v.SSDEV_MODE === 'project';
  const body = [
    '# ssdev Development Environment',
    '',
    'You are running inside an ssdev coding-agent container.',
    '',
    '## Environment',
    '',
    `- SSDEV_MODE=${v.SSDEV_MODE}`,
    `- SSDEV_PROJECT_DIR=${v.SSDEV_PROJECT_DIR}`,
    `- SSDEV_APP_DIR=${v.SSDEV_APP_DIR}`,
    `- SSDEV_VENDOR_DIR=${v.SSDEV_VENDOR_DIR}`,
    `- SSDEV_BIN_DIR=${v.SSDEV_BIN_DIR}`,
    `- SSDEV_APP_URL=${v.SSDEV_APP_URL}`,
    '',
    ...(project ? [
      `Work in ${v.SSDEV_PROJECT_DIR}. This checkout is the Silverstripe application.`,
      'Inspect dependencies in "$SSDEV_VENDOR_DIR".',
      'PATH searches system tools first, then "$SSDEV_BIN_DIR".',
      '',
      '## Development Commands',
      '',
      'Use the project\'s scripts and check tool availability first. Examples when installed include',
      '`command -v phpunit`, `phpunit`, `phpstan analyse`, `phpcs` and `npm run build`.',
      'Use `"$SSDEV_BIN_DIR/phpunit"` to select the application binary explicitly, or',
      '`"$SSDEV_BIN_DIR/<tool>"` for any other application binary.',
      'Do not install missing dependencies automatically.',
      '',
      'Direct commands use the current directory. The internal proxy runs locally in "$SSDEV_APP_DIR"',
      'without changing your working directory:',
      '',
      '    ssdev exec -- composer show',
      '    ssdev run -- vendor/bin/phpunit',
      '',
    ] : [
      'The current repository contains a Silverstripe module.',
      '',
      'A separate Silverstripe application has been provisioned for developing and testing this module.',
      'The module is already integrated into this application.',
      '',
      '## Source Code',
      '',
      `Make module source code changes within ${v.SSDEV_PROJECT_DIR}.`,
      `The application in ${v.SSDEV_APP_DIR} is managed by ssdev. Avoid modifying generated`,
      'application files as part of a module implementation; such changes may be lost during reprovisioning.',
      'Inspect the generated application\'s vendor directory when researching framework classes and installed dependencies.',
      '',
      '## Development Commands',
      '',
      'Direct commands use the current directory. Run `composer validate` and project scripts such as',
      '`npm run build` from the module checkout. The generated application supplies the Composer dependencies.',
      'PATH searches system tools first, then "$SSDEV_BIN_DIR". Use `"$SSDEV_BIN_DIR/<tool>"` for an',
      'exact application binary. Invoke module-local tools explicitly and check availability before use.',
      '',
      'The internal proxy runs `ssdev exec` and `ssdev run` commands in "$SSDEV_APP_DIR" inside this',
      'agent container and leaves your working directory unchanged. Examples when the tools are installed:',
      '',
      '    ssdev exec -- composer show',
      '    ssdev exec -- vendor/bin/phpunit "$SSDEV_PROJECT_DIR/tests"',
      '    ssdev exec -- phpstan analyse "$SSDEV_PROJECT_DIR/src"',
      '    ssdev exec -- phpcs "$SSDEV_PROJECT_DIR/src"',
      '',
      'Only when requested, edit `ssdev.module-deps` in the module\'s `package.json` and run',
      '`ssdev update-module-deps`. New binaries are available immediately. Do not install missing',
      'dependencies automatically.',
      '',
    ]),
    'External validation through the host-side CLI is separate from the internal proxy.',
    '',
    '## Browser Access',
    '',
    'Use the separate webserver at "$SSDEV_APP_URL". `localhost` refers to the agent container itself.',
    'Use the existing server with Playwright and Chromium; starting another development server is unnecessary.',
    '',
    '    playwright screenshot --browser chromium "$SSDEV_APP_URL" /tmp/application.png',
    '',
    '## Environment Limitations',
    '',
    'Container lifecycle management is performed externally.',
    'Docker and Docker Compose are unavailable inside this container.',
    '',
    `Respect existing ${project ? 'project' : 'module'} instructions and development conventions.`,
    '',
  ];
  return body.join('\n');
}

function realPath(p) {
  try {
    return fs.realpathSync(p);
  } catch (error) { // eslint-disable-line no-unused-vars
    return path.resolve(p);
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function assertOutsideEnvRoots(dir, env) {
  ['SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR', 'SSDEV_VENDOR_DIR', 'SSDEV_BIN_DIR'].forEach((key) => {
    if (env[key] && isInside(dir, realPath(env[key]))) {
      throw new Error(`ssdev context would be written inside ${key}; refusing to write there`);
    }
  });
}

function assertNoSymlinkComponent(dir, base) {
  const rel = path.relative(base, dir);
  if (!rel || rel.startsWith('..')) return;
  let current = base;
  rel.split(path.sep).forEach((part) => {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`${current} is a symbolic link; refusing to write through it`);
    } catch (error) {
      if (error.message.includes('symbolic link')) throw error;
    }
  });
}

function assertNotSymlink(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error(`${file} is a symbolic link; refusing to overwrite it`);
  } catch (error) {
    if (error.message.includes('symbolic link')) throw error;
  }
}

function assertExistingDirs(env) {
  ['SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR'].forEach((key) => {
    try {
      if (!fs.statSync(env[key]).isDirectory()) throw new Error('not a directory');
    } catch (error) { // eslint-disable-line no-unused-vars
      throw new Error(`${key} must be an existing directory`);
    }
  });
}

function writeContextFile(env) {
  assertExistingDirs(env);
  const content = renderContext(env);
  const home = realPath(env.HOME);
  const dir = path.join(home, '.ssdev-context');
  assertOutsideEnvRoots(dir, env);
  assertNoSymlinkComponent(dir, path.parse(dir).root);
  fs.mkdirSync(dir, { recursive: true });
  assertNoSymlinkComponent(dir, path.parse(dir).root);
  assertOutsideEnvRoots(realPath(dir), env);
  const file = path.join(dir, 'context.md');
  assertNotSymlink(file);
  fs.writeFileSync(file, content);
  return { dir, file };
}

function mergeOpenCodeConfig(env, contextFile) {
  const home = realPath(env.HOME);
  if (env.OPENCODE_CONFIG_DIR && !path.isAbsolute(env.OPENCODE_CONFIG_DIR)) {
    throw new Error('OPENCODE_CONFIG_DIR must be an absolute path');
  }
  if (env.XDG_CONFIG_HOME && !path.isAbsolute(env.XDG_CONFIG_HOME)) {
    throw new Error('XDG_CONFIG_HOME must be an absolute path');
  }
  const configDir = env.OPENCODE_CONFIG_DIR
    ? realPath(env.OPENCODE_CONFIG_DIR)
    : path.join(env.XDG_CONFIG_HOME ? realPath(env.XDG_CONFIG_HOME) : path.join(home, '.config'), 'opencode');
  const configBase = path.dirname(configDir);
  const configFile = path.join(configDir, 'opencode.json');
  assertNoSymlinkComponent(configDir, path.parse(configDir).root);
  assertNotSymlink(configBase);
  assertOutsideEnvRoots(configDir, env);
  fs.mkdirSync(configDir, { recursive: true });
  assertNoSymlinkComponent(configDir, path.parse(configDir).root);
  assertOutsideEnvRoots(realPath(configDir), env);
  let config = {};
  assertNotSymlink(configFile);
  if (fs.existsSync(configFile)) {
    try {
      config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    } catch (error) { // eslint-disable-line no-unused-vars
      throw new Error(`existing ${configFile} is not valid JSON; refusing to overwrite it`);
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error(`existing ${configFile} must contain a JSON object`);
    }
  }
  let instructions = [];
  if (Array.isArray(config.instructions)) instructions = [...config.instructions];
  else if (typeof config.instructions === 'string') instructions = [config.instructions];
  else if (config.instructions !== undefined) throw new Error(`existing ${configFile} has non-string, non-array instructions`);
  if (instructions.includes(contextFile)) return;
  instructions.push(contextFile);
  config.instructions = instructions;
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { // eslint-disable-line no-unused-vars
    return null;
  }
}

// Pi's --append-system-prompt replaces discovery of APPEND_SYSTEM.md, so
// the entrypoint merges Pi's selected file (trusted project file, else the
// agent-dir fallback) into the flag input instead.
// Pi options that consume the following argument as a value. Scanning must
// skip those values, else e.g. `--append-system-prompt --approve` would be
// misread as a trust approval. `--flag=value` forms never consume a value.
const PI_VALUE_FLAGS = new Set([
  '--provider', '--model', '--api-key', '--system-prompt', '--append-system-prompt',
  '--mode', '--session', '--session-id', '--fork', '--session-dir', '--agent-dir',
  '--name', '-n', '--models', '--tools', '-t', '--exclude-tools', '-xt',
  '--thinking', '--extension', '-e', '--skill', '--prompt-template', '--theme',
  '--use-theme', '--tui-mode', '--export',
]);

function parsePiHead(args) {
  const head = args.slice(0, args.indexOf('--') === -1 ? undefined : args.indexOf('--'));
  let approved;
  let agentDir;
  for (let i = 0; i < head.length; i += 1) {
    const arg = head[i];
    const eq = arg.indexOf('=');
    const flag = eq !== -1 && arg.startsWith('--') ? arg.slice(0, eq) : arg;
    if (flag === '--approve' || flag === '-a') approved = true;
    else if (flag === '--no-approve' || flag === '-na') approved = false;
    else if (flag === '--agent-dir') {
      agentDir = eq !== -1 ? arg.slice(eq + 1) : head[i + 1];
      if (eq === -1) i += 1;
    } else if (PI_VALUE_FLAGS.has(flag) && eq === -1) {
      i += 1; // skip the option's value
    }
  }
  return { approved, agentDir };
}

function piAgentDir(env, args) {
  return parsePiHead(args).agentDir || env.PI_CODING_AGENT_DIR || path.join(realPath(env.HOME), '.pi', 'agent');
}

function piProjectTrusted(env, args) {
  const { approved } = parsePiHead(args);
  if (approved !== undefined) return approved;
  const agentDir = piAgentDir(env, args);
  const trust = readJsonSafe(path.join(agentDir, 'trust.json'));
  if (trust && typeof trust === 'object') {
    for (let dir = realPath(env.SSDEV_PROJECT_DIR); ; dir = path.dirname(dir)) {
      if (typeof trust[dir] === 'boolean') return trust[dir];
      if (path.dirname(dir) === dir) break;
    }
  }
  const settings = readJsonSafe(path.join(agentDir, 'settings.json'));
  // shortcut: unresolved trust (interactive `ask`, no stored decision) is
  // treated as untrusted; the flag then suppresses Pi's own discovery, so a
  // project APPEND_SYSTEM.md is only merged on the next run after approval
  // is stored. Merging optimistically would leak untrusted instructions.
  return Boolean(settings && settings.defaultProjectTrust === 'always');
}

function piFlagFile(env, args, dir, file) {
  const candidates = [];
  if (piProjectTrusted(env, args)) {
    candidates.push(path.join(env.SSDEV_PROJECT_DIR, '.pi', 'APPEND_SYSTEM.md'));
  }
  candidates.push(path.join(piAgentDir(env, args), 'APPEND_SYSTEM.md'));
  const selected = candidates.find((candidate) => fs.existsSync(candidate));
  if (!selected) return file;
  assertNotSymlink(selected);
  const merged = path.join(dir, 'context-merged.md');
  assertNotSymlink(merged);
  const existing = fs.readFileSync(selected, 'utf8');
  const separator = existing.endsWith('\n\n') ? '' : '\n\n';
  fs.writeFileSync(merged, `${existing}${separator}${fs.readFileSync(file, 'utf8')}`);
  return merged;
}

function exitWith(result) {
  if (result.signal) {
    process.kill(process.pid, result.signal);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

function exec(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', env });
    const forward = (sig) => { child.kill(sig); };
    ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'].forEach((sig) => process.on(sig, forward));
    child.on('error', reject);
    child.on('exit', (status, signal) => {
      ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'].forEach((sig) => process.off(sig, forward));
      resolve({ status, signal });
    });
  });
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command) fail('no agent command given');
  const agent = path.basename(command);
  if (!AGENTS.has(agent)) {
    // Not an agent CLI (e.g. debugging shell): run unchanged.
    try {
      exitWith(await exec(command, args, process.env));
    } catch (error) {
      fail(error.message);
    }
    return;
  }
  try {
    const { dir, file } = writeContextFile(process.env);
    let execArgs = args;
    const env = { ...process.env };
    if (agent === 'pi') {
      execArgs = ['--append-system-prompt', piFlagFile(process.env, args, dir, file), ...args];
    } else if (agent === 'copilot') {
      // COPILOT_CUSTOM_INSTRUCTIONS_DIRS files are only referenced, not
      // injected, in unattended runs; the user-level file is injected.
      if (env.COPILOT_HOME && !path.isAbsolute(env.COPILOT_HOME)) {
        fail('COPILOT_HOME must be an absolute path');
      }
      const copilotDir = env.COPILOT_HOME ? realPath(env.COPILOT_HOME) : path.join(realPath(env.HOME), '.copilot');
      assertNoSymlinkComponent(copilotDir, path.parse(copilotDir).root);
      assertOutsideEnvRoots(copilotDir, env);
      fs.mkdirSync(copilotDir, { recursive: true });
      assertNoSymlinkComponent(copilotDir, path.parse(copilotDir).root);
      assertOutsideEnvRoots(realPath(copilotDir), env);
      const instructionsFile = path.join(copilotDir, 'copilot-instructions.md');
      assertNotSymlink(instructionsFile);
      const start = '<!-- ssdev-context:start -->';
      const end = '<!-- ssdev-context:end -->';
      const block = `${start}\n${fs.readFileSync(file, 'utf8')}${end}\n`;
      if (fs.existsSync(instructionsFile)) {
        const existing = fs.readFileSync(instructionsFile, 'utf8');
        const starts = existing.split(start).length - 1;
        const ends = existing.split(end).length - 1;
        const reversed = starts === 1 && existing.indexOf(start) > existing.indexOf(end);
        if (starts !== ends || starts > 1 || reversed) {
          fail('existing copilot-instructions.md has malformed ssdev context markers');
        }
        if (starts === 1) {
          fs.writeFileSync(instructionsFile, existing.replace(new RegExp(`${start}[\\s\\S]*?${end}\\n?`), () => block));
        } else {
          const separator = existing.endsWith('\n\n') ? '' : '\n\n';
          fs.writeFileSync(instructionsFile, `${existing}${separator}${block}`);
        }
      } else {
        fs.writeFileSync(instructionsFile, block);
      }
    } else if (agent === 'opencode') {
      mergeOpenCodeConfig(process.env, file);
    }
    exitWith(await exec(command, execArgs, env));
  } catch (error) {
    fail(error.message);
  }
}

if (require.main === module) main();

module.exports = {
  renderContext, assertSafeUrl, mergeOpenCodeConfig,
};
