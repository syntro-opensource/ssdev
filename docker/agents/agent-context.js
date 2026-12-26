const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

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
    throw new Error(`SSDEV_APP_URL is not a valid URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`SSDEV_APP_URL must be an HTTP(S) URL: ${value}`);
  }
  if (url.username || url.password) {
    throw new Error('SSDEV_APP_URL must not contain embedded credentials');
  }
  for (const key of url.searchParams.keys()) {
    if (/token|secret|password|passwd|api[-_]?key|auth/i.test(key)) {
      throw new Error(`SSDEV_APP_URL must not contain sensitive query parameter: ${key}`);
    }
  }
}

function readEnv(env) {
  const values = {};
  for (const key of REQUIRED) {
    const value = env[key];
    if (!value) throw new Error(`${key} is not set; cannot generate ssdev context`);
    values[key] = value;
  }
  if (values.SSDEV_MODE !== 'project' && values.SSDEV_MODE !== 'module') {
    throw new Error("SSDEV_MODE must be either 'project' or 'module'");
  }
  for (const key of ['SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR', 'SSDEV_VENDOR_DIR', 'SSDEV_BIN_DIR']) {
    if (!path.isAbsolute(values[key])) throw new Error(`${key} must be an absolute path: ${values[key]}`);
  }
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
      'Use `"$SSDEV_BIN_DIR/phpunit"` to select the application binary explicitly.',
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
      'PATH searches system tools first, then "$SSDEV_BIN_DIR". Invoke module-local tools explicitly and',
      'check availability before use.',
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

function contextDir(env) {
  const home = env.HOME;
  if (!home) throw new Error('HOME is not set; cannot generate ssdev context');
  const dir = path.join(realPath(home), '.ssdev-context');
  for (const key of ['SSDEV_PROJECT_DIR', 'SSDEV_APP_DIR']) {
    const root = realPath(env[key]);
    if (dir === root || dir.startsWith(`${root}${path.sep}`)) {
      throw new Error(`ssdev context directory would be inside ${key}; refusing to write there`);
    }
  }
  return dir;
}

function writeContextFile(env) {
  const dir = contextDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'context.md');
  fs.writeFileSync(file, renderContext(env));
  return { dir, file };
}

function mergeOpenCodeConfig(env, contextFile) {
  const configDir = path.join(realPath(env.HOME), '.config', 'opencode');
  const configFile = path.join(configDir, 'opencode.json');
  let config = {};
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
  const instructions = Array.isArray(config.instructions) ? [...config.instructions] : [];
  if (!instructions.includes(contextFile)) instructions.push(contextFile);
  config.instructions = instructions;
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command) fail('no agent command given');
  const agent = path.basename(command);
  if (!AGENTS.has(agent)) {
    // Not an agent CLI (e.g. debugging shell): run unchanged.
    const result = spawnSync(command, args, { stdio: 'inherit' });
    if (result.error) fail(result.error.message);
    process.exit(result.status === null ? 1 : result.status);
  }
  try {
    const { dir, file } = writeContextFile(process.env);
    let execArgs = args;
    const env = { ...process.env };
    if (agent === 'pi') {
      execArgs = ['--append-system-prompt', file, ...args];
    } else if (agent === 'copilot') {
      fs.writeFileSync(path.join(dir, 'AGENTS.md'), fs.readFileSync(file, 'utf8'));
      const dirs = (env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS || '').split(',').map((d) => d.trim()).filter(Boolean);
      if (!dirs.includes(dir)) dirs.push(dir);
      env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS = dirs.join(',');
    } else if (agent === 'opencode') {
      mergeOpenCodeConfig(process.env, file);
    }
    const result = spawnSync(command, execArgs, { stdio: 'inherit', env });
    if (result.error) fail(result.error.message);
    process.exit(result.status === null ? 1 : result.status);
  } catch (error) {
    fail(error.message);
  }
}

if (require.main === module) main();

module.exports = {
  renderContext, assertSafeUrl, contextDir, mergeOpenCodeConfig,
};
