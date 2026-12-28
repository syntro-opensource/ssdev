#!/usr/bin/env node
/* eslint-disable no-bitwise, no-restricted-syntax, no-continue */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NATIVE_DIRECTORIES = {
  pi: path.join('.pi', 'agent'),
  copilot: '.copilot',
  opencode: path.join('.config', 'opencode'),
};

/**
 * Resolve a native CLI config-home override, or the default path below HOME.
 * @param {string} agent pi, copilot, or opencode
 * @param {string} homeRoot canonical container home
 * @param {NodeJS.ProcessEnv} env container environment
 * @return {{destination: string, withinHome: boolean}} native destination
 */
function nativeDestination(agent, homeRoot, env) {
  const variables = {
    pi: 'PI_CODING_AGENT_DIR',
    copilot: 'COPILOT_HOME',
    opencode: 'OPENCODE_CONFIG_DIR',
  };
  const variable = variables[agent];
  const override = env[variable];
  if (override) {
    if (!path.isAbsolute(override)) throw new Error(`${variable} must be an absolute path`);
    return { destination: path.normalize(override), withinHome: false };
  }
  if (agent === 'opencode' && env.XDG_CONFIG_HOME) {
    if (!path.isAbsolute(env.XDG_CONFIG_HOME)) throw new Error('XDG_CONFIG_HOME must be an absolute path');
    return { destination: path.join(env.XDG_CONFIG_HOME, 'opencode'), withinHome: false };
  }
  return { destination: path.join(homeRoot, NATIVE_DIRECTORIES[agent]), withinHome: true };
}

function isInside(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Return a physical path for an existing path, or a lexical path for a missing one.
 * @param {string} value path to canonicalize
 * @return {string} canonical path
 */
function canonical(value) {
  const absolute = path.resolve(value);
  const missing = [];
  let current = absolute;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Check for symbolic links below an already canonical base directory.
 * @param {string} directory path to inspect
 * @param {string} base canonical directory containing the path
 * @return {void}
 */
function assertNoSymlinkComponents(directory, base) {
  const relative = path.relative(base, directory);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`refusing to write outside ${base}`);
  }
  let current = base;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`refusing to write through symlink ${current}`);
  }
}

/**
 * Test whether a path exists without following a final symbolic link.
 * @param {string} value path to inspect
 * @return {boolean} whether the path exists
 */
function exists(value) {
  try {
    fs.lstatSync(value);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * Resolve a relative symlink target one component at a time.
 * @param {string[]} components target components
 * @param {string} current resolved parent directory
 * @param {string} root canonical selected tree
 * @param {number} depth recursion depth
 * @return {string} resolved target path
 */
function resolveComponents(components, current, root, depth) {
  if (depth > 40) throw new Error('symlink chain is too deep or cyclic');
  let resolved = current;
  for (const component of components) {
    if (exists(resolved) && !fs.statSync(resolved).isDirectory()) {
      throw new Error('non-directory path component');
    }
    if (!component || component === '.') continue;
    if (component === '..') {
      resolved = path.dirname(resolved);
    } else {
      const candidate = path.join(resolved, component);
      let linked = false;
      try {
        linked = fs.lstatSync(candidate).isSymbolicLink();
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (linked) {
        const target = fs.readlinkSync(candidate);
        if (path.isAbsolute(target)) throw new Error('absolute symlink target');
        resolved = resolveComponents(target.split('/'), resolved, root, depth + 1);
      } else resolved = candidate;
    }
    if (!isInside(resolved, root)) throw new Error('target leaves the selected directory');
  }
  return resolved;
}

/**
 * Resolve a copied symlink without following an external target.
 * @param {string} link copied symbolic link
 * @param {string} root canonical copied tree
 * @return {string} existing target inside the copied tree
 */
function resolveLink(link, root) {
  const target = fs.readlinkSync(link);
  if (path.isAbsolute(target)) throw new Error('absolute symlink target');
  const resolved = resolveComponents(target.split('/'), path.dirname(link), root, 0);
  if (!fs.existsSync(resolved)) throw new Error('target does not exist');
  return resolved;
}

/**
 * Remove unsupported links and special files from a copied tree.
 * @param {string} root canonical copied tree
 * @return {void}
 */
function validateLinks(root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const item = path.join(root, entry.name);
    const stat = fs.lstatSync(item);
    if (stat.isSymbolicLink()) {
      try {
        resolveLink(item, root);
      } catch (error) {
        process.stderr.write(`ssdev: skipping unsupported symlink ${path.relative(root, item)}: ${error.message}\n`);
        fs.unlinkSync(item);
      }
    } else if (stat.isDirectory()) {
      validateLinks(item);
    } else if (!stat.isFile()) {
      process.stderr.write(`ssdev: skipping unsupported file ${path.relative(root, item)}\n`);
      fs.rmSync(item, { force: true });
    }
  }
}

/**
 * Make a copied tree writable by its container owner without removing execute bits.
 * @param {string} directory copied directory
 * @return {void}
 */
function makeWritable(directory) {
  const directoryMode = fs.statSync(directory).mode & 0o7777;
  fs.chmodSync(directory, directoryMode | 0o700);
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const item = path.join(directory, entry.name);
    const stat = fs.lstatSync(item);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) makeWritable(item);
    else if (stat.isFile()) fs.chmodSync(item, (stat.mode & 0o7777) | 0o600);
  }
}

/**
 * Move a path, working around Docker Desktop EXDEV errors for image directories.
 * @param {string} source source path
 * @param {string} destination destination path
 * @return {void}
 */
function move(source, destination) {
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    execFileSync('/bin/mv', [source, destination], { stdio: 'inherit' });
  }
}

/**
 * Install a prepared copy, retaining the old destination if installation fails.
 * @param {string} staging prepared destination directory
 * @param {string} destination final native directory
 * @param {string} parent destination parent directory
 * @return {void}
 */
function installCopy(staging, destination, parent) {
  let backup;
  let preserveBackup = false;
  try {
    if (exists(destination)) {
      backup = fs.mkdtempSync(path.join(parent, '.ssdev-config-old-'));
      move(destination, path.join(backup, 'previous'));
    }
    move(staging, destination);
  } catch (error) {
    if (backup && !exists(destination) && exists(path.join(backup, 'previous'))) {
      try {
        move(path.join(backup, 'previous'), destination);
      } catch (restoreError) {
        preserveBackup = true;
        throw new Error(`could not restore previous configuration; it remains at ${path.join(backup, 'previous')}: ${restoreError.message}`);
      }
    }
    throw error;
  } finally {
    if (backup && !preserveBackup) fs.rmSync(backup, { recursive: true, force: true });
  }
}

/**
 * Copy one selected host tree into an agent's fresh native configuration directory.
 * @param {string} agent pi, copilot, or opencode
 * @param {string} source staged read-only source directory
 * @param {string} home writable container home directory
 * @param {Object} options optional environment and working directory
 * @param {NodeJS.ProcessEnv} options.env container environment
 * @param {string} options.cwd container working directory
 * @return {string} installed native destination
 */
function copyUserConfig(agent, source, home, { env = process.env, cwd = process.cwd() } = {}) {
  if (!Object.prototype.hasOwnProperty.call(NATIVE_DIRECTORIES, agent)) {
    throw new Error(`unknown coding agent: ${agent}`);
  }
  if (!path.isAbsolute(source) || !path.isAbsolute(home)) throw new Error('source and home must be absolute paths');
  let sourceStat;
  try {
    sourceStat = fs.lstatSync(source);
  } catch (error) {
    throw new Error(`cannot access selected configuration ${source}: ${error.code || error.message}`);
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new Error(`selected configuration is not a real directory: ${source}`);
  }
  const sourceRoot = fs.realpathSync(source);
  if (sourceRoot === path.parse(sourceRoot).root) throw new Error('refusing to use the filesystem root as agent configuration');
  fs.accessSync(sourceRoot, fs.constants.R_OK);
  fs.readdirSync(sourceRoot);
  const homeRoot = fs.realpathSync(home);
  if (homeRoot === path.parse(homeRoot).root) throw new Error('refusing to use the filesystem root as HOME');
  const native = nativeDestination(agent, homeRoot, env);
  const { destination } = native;
  if (native.withinHome) assertNoSymlinkComponents(destination, homeRoot);
  else if (exists(destination) && fs.lstatSync(destination).isSymbolicLink()) {
    throw new Error(`refusing to write through symlink ${destination}`);
  }
  const canonicalDestination = canonical(destination);
  if (isInside(homeRoot, canonicalDestination)) {
    throw new Error('refusing to replace HOME or its parent with agent configuration');
  }
  const protectedRoots = [
    sourceRoot,
    cwd,
    env.SSDEV_PROJECT_DIR,
    env.SSDEV_APP_DIR,
    env.SSDEV_VENDOR_DIR,
    env.SSDEV_BIN_DIR,
    '/var/run/docker.sock',
  ].filter(Boolean);
  for (const protectedRoot of protectedRoots) {
    const canonicalRoot = canonical(protectedRoot);
    const overlaps = isInside(canonicalDestination, canonicalRoot)
      || isInside(canonicalRoot, canonicalDestination);
    if (overlaps) {
      throw new Error(`refusing to write agent configuration inside or above ${protectedRoot}`);
    }
  }
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (native.withinHome) assertNoSymlinkComponents(destination, homeRoot);
  else if (exists(destination) && fs.lstatSync(destination).isSymbolicLink()) {
    throw new Error(`refusing to write through symlink ${destination}`);
  }
  const staging = fs.mkdtempSync(path.join(parent, '.ssdev-config-new-'));
  try {
    try {
      fs.cpSync(sourceRoot, staging, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      });
    } catch (error) {
      throw new Error(`could not copy ${sourceRoot} to ${destination}: ${error.code || error.message}`);
    }
    validateLinks(staging);
    makeWritable(staging);
    installCopy(staging, destination, parent);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return destination;
}

function main() {
  const [agent, source, home] = process.argv.slice(2);
  if (!agent || !source || !home) {
    process.stderr.write('ssdev: usage: ssdev-agent-config-copy.js AGENT SOURCE HOME\n');
    process.exitCode = 1;
    return;
  }
  try {
    copyUserConfig(agent, source, home);
  } catch (error) {
    process.stderr.write(`ssdev: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = {
  NATIVE_DIRECTORIES,
  copyUserConfig,
  resolveLink,
};
