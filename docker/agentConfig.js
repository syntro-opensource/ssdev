const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_CONFIG_DIRS = {
  pi: 'agents/pi',
  copilot: 'agents/copilot',
  opencode: 'agents/opencode',
};

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Test whether a path is equal to or below another path.
 * @param {string} child candidate path
 * @param {string} parent possible parent path
 * @return {boolean} whether child is inside parent
 */
function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Reject sources that would expose the whole home directory or Docker socket.
 * @param {string} source selected source path
 * @param {string} home host home directory
 * @return {void}
 */
function assertSafeSource(source, home) {
  let safetySource = source;
  let safetyHome = home;
  try {
    safetySource = fs.realpathSync(source);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  try {
    safetyHome = fs.realpathSync(home);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  if (safetySource === path.parse(safetySource).root || isInside(safetyHome, safetySource)) {
    throw new Error(`ssdev: refusing to mount the host home or its parent as agent configuration: ${source}`);
  }
  let dockerSocket = '/var/run/docker.sock';
  try {
    dockerSocket = path.join(fs.realpathSync('/var/run'), 'docker.sock');
  } catch (error) { // eslint-disable-line no-unused-vars
    // The lexical check above also covers hosts without /var/run.
  }
  const socketPaths = ['/var/run/docker.sock', '/run/docker.sock', dockerSocket];
  if (socketPaths.some((socket) => isInside(socket, source) || isInside(socket, safetySource))) {
    throw new Error(`ssdev: refusing to mount the Docker socket or its parent as agent configuration: ${source}`);
  }
}

/**
 * Read the optional ssdev-owned JSON settings without interpreting native agent files.
 * @param {string} configFile absolute path to config.json
 * @return {Object} parsed settings, or an empty object when the file is absent
 */
function readSettings(configFile) {
  let contents;
  try {
    contents = fs.readFileSync(configFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`ssdev: cannot read ${configFile}: ${error.code || error.message}`);
  }
  let settings;
  try {
    settings = JSON.parse(contents);
  } catch (error) { // eslint-disable-line no-unused-vars
    throw new Error(`ssdev: malformed JSON in ${configFile}; expected a JSON object`);
  }
  if (!isObject(settings)) {
    throw new Error(`ssdev: ${configFile} must contain a JSON object`);
  }
  return settings;
}

/**
 * Resolve one agent's host source directory.
 * @param {string} name pi, copilot, or opencode
 * @param {Object} options optional environment and home directory
 * @param {NodeJS.ProcessEnv} options.env environment variables
 * @param {string} options.home host user's home directory
 * @return {{root: string, source: string, configFile: string}} resolved paths
 */
function resolveAgentConfig(name, { env = process.env, home = os.homedir() } = {}) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG_DIRS, name)) {
    throw new Error(`ssdev: unknown coding agent: ${name}`);
  }
  if (typeof home !== 'string' || !home) throw new Error('ssdev: cannot determine the host home directory');
  const homeDirectory = path.resolve(home);
  const override = env.SSDEV_CONFIG_DIR;
  if (override !== undefined && (typeof override !== 'string' || !override)) {
    throw new Error('ssdev: SSDEV_CONFIG_DIR must be a non-empty path');
  }
  const root = override ? path.resolve(homeDirectory, override) : path.join(homeDirectory, '.ssdev');
  const configFile = path.join(root, 'config.json');
  const settings = readSettings(configFile);
  let configured = DEFAULT_CONFIG_DIRS[name];
  if (settings.agents !== undefined) {
    if (!isObject(settings.agents)) throw new Error(`ssdev: agents in ${configFile} must be an object`);
    if (Object.prototype.hasOwnProperty.call(settings.agents, name)) {
      const agentSettings = settings.agents[name];
      if (!isObject(agentSettings)) throw new Error(`ssdev: agents.${name} in ${configFile} must be an object`);
      if (Object.prototype.hasOwnProperty.call(agentSettings, 'configDir')) {
        if (typeof agentSettings.configDir !== 'string' || !agentSettings.configDir) {
          throw new Error(`ssdev: agents.${name}.configDir in ${configFile} must be a non-empty path`);
        }
        configured = agentSettings.configDir;
      }
    }
  }
  const source = path.isAbsolute(configured)
    ? path.normalize(configured)
    : path.resolve(root, configured);
  assertSafeSource(source, homeDirectory);
  return { root, source, configFile };
}

/**
 * Create a missing configuration directory without changing existing directories.
 * @param {string} directory directory to ensure
 * @return {void}
 */
function ensureDirectory(directory) {
  const existed = fs.existsSync(directory);
  try {
    if (!existed) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
    } else if (!fs.statSync(directory).isDirectory()) {
      throw new Error('not a directory');
    }
  } catch (error) {
    if (error.message === 'not a directory') {
      throw new Error(`ssdev: configuration path is not a directory: ${directory}`);
    }
    throw new Error(`ssdev: cannot create configuration directory ${directory}: ${error.code || error.message}`);
  }
}

/**
 * Resolve and prepare the selected source for a new agent launch.
 * @param {string} name pi, copilot, or opencode
 * @param {Object} options optional environment and home directory
 * @param {NodeJS.ProcessEnv} options.env environment variables
 * @param {string} options.home host user's home directory
 * @return {{root: string, source: string, configFile: string}} resolved paths
 */
function prepareAgentConfig(name, options = {}) {
  const resolved = resolveAgentConfig(name, options);
  ensureDirectory(resolved.root);
  ensureDirectory(resolved.source);
  try {
    fs.accessSync(resolved.source, fs.constants.R_OK);
    fs.readdirSync(resolved.source);
  } catch (error) {
    throw new Error(`ssdev: cannot read selected ${name} configuration directory ${resolved.source}: ${error.code || error.message}`);
  }
  return resolved;
}

module.exports = {
  DEFAULT_CONFIG_DIRS,
  resolveAgentConfig,
  prepareAgentConfig,
};
