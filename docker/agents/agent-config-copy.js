#!/usr/bin/env node
/* eslint-disable no-bitwise, no-restricted-syntax, no-continue */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const NATIVE_DIRECTORIES = {
  pi: path.join('.pi', 'agent'),
  copilot: '.copilot',
  opencode: path.join('.config', 'opencode'),
};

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
 * Require an existing, traversable directory path component.
 * @param {string} value path to inspect
 * @return {void}
 */
function assertDirectory(value) {
  let stat;
  try {
    stat = fs.lstatSync(value);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new Error('missing path component');
    }
    throw error;
  }
  if (stat.isSymbolicLink()) throw new Error('unresolved symlink component');
  if (!stat.isDirectory()) throw new Error('non-directory path component');
  fs.accessSync(value, fs.constants.X_OK);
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
    assertDirectory(resolved);
    if (!component || component === '.') continue;
    if (component === '..') {
      resolved = path.dirname(resolved);
    } else {
      const candidate = path.join(resolved, component);
      let stat;
      try {
        stat = fs.lstatSync(candidate);
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
          throw new Error('missing path component');
        }
        throw error;
      }
      if (stat.isSymbolicLink()) {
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
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new Error('target does not exist');
    }
    throw error;
  }
  if (stat.isSymbolicLink()) throw new Error('unresolved symlink target');
  if (stat.isDirectory()) fs.accessSync(resolved, fs.constants.X_OK);
  return resolved;
}

/**
 * Remove unsupported links and special files from a copied tree.
 * @param {string} directory directory to inspect
 * @param {string} root original configuration root
 * @return {void}
 */
function validateLinks(directory, root = directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const item = path.join(directory, entry.name);
    const stat = fs.lstatSync(item);
    if (stat.isSymbolicLink()) {
      try {
        resolveLink(item, root);
      } catch (error) {
        process.stderr.write(`ssdev: skipping unsupported symlink ${path.relative(root, item)}: ${error.message}\n`);
        fs.unlinkSync(item);
      }
    } else if (stat.isDirectory()) {
      validateLinks(item, root);
    } else if (!stat.isFile()) {
      process.stderr.write(`ssdev: skipping unsupported file ${path.relative(root, item)}\n`);
      fs.rmSync(item, { force: true });
    }
  }
}

/**
 * Warn about special files that Node's recursive copy does not import.
 * @param {string} directory source directory
 * @param {string} root original source root
 * @return {void}
 */
function warnAboutSpecialFiles(directory, root = directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const item = path.join(directory, entry.name);
    const stat = fs.lstatSync(item);
    if (stat.isDirectory()) warnAboutSpecialFiles(item, root);
    else if (!stat.isFile() && !stat.isSymbolicLink()) {
      process.stderr.write(`ssdev: skipping unsupported file ${path.relative(root, item)}\n`);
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
 * Refuse a persistent mount point or failed mount inspection.
 * @param {string} directory destination directory
 * @return {void}
 */
function assertNotMountPoint(directory) {
  if (!exists(directory)) return;
  const result = spawnSync('/usr/bin/mountpoint', ['-q', directory], { stdio: 'ignore' });
  if (result.error) throw result.error;
  if (result.status === 0) throw new Error(`refusing to replace persistent mount point ${directory}`);
  // Docker Desktop returns 32 for a non-mount point; status 1 is an error.
  if (result.status !== 32) throw new Error(`could not inspect mount point ${directory}: exit ${result.status}`);
}

/**
 * Inspect existing non-symlink entries below a destination before deletion.
 * @param {string} directory existing destination directory
 * @return {void}
 */
function assertNoNestedMountPoints(directory) {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink()) return;
  if (!stat.isDirectory()) {
    assertNotMountPoint(directory);
    return;
  }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const item = path.join(directory, entry.name);
    const entryStat = fs.lstatSync(item);
    if (entryStat.isSymbolicLink()) continue;
    assertNotMountPoint(item);
    if (entryStat.isDirectory()) assertNoNestedMountPoints(item);
  }
}

/**
 * Check the destination, its ancestors, and nested entries before replacement.
 * @param {string} destination final native directory
 * @return {void}
 */
function assertNoPersistentMounts(destination) {
  assertNotMountPoint(destination);
  const { root } = path.parse(destination);
  let current = path.dirname(destination);
  while (current !== root) {
    assertNotMountPoint(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (exists(destination)) assertNoNestedMountPoints(destination);
}

/**
 * Install a prepared copy in the ephemeral container lifecycle.
 * @param {string} staging prepared destination directory
 * @param {string} destination final native directory
 * @return {void}
 */
function installCopy(staging, destination) {
  assertNoPersistentMounts(destination);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.renameSync(staging, destination);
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
  const destination = path.join(homeRoot, NATIVE_DIRECTORIES[agent]);
  assertNoSymlinkComponents(destination, homeRoot);
  const canonicalDestination = canonical(destination);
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
  assertNoPersistentMounts(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  assertNoSymlinkComponents(destination, homeRoot);
  const staging = fs.mkdtempSync(path.join(parent, '.ssdev-config-new-'));
  try {
    warnAboutSpecialFiles(sourceRoot);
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
    makeWritable(staging);
    validateLinks(staging);
    assertNoSymlinkComponents(destination, homeRoot);
    installCopy(staging, destination);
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
  assertNoPersistentMounts,
  copyUserConfig,
  resolveLink,
};
