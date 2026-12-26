#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const { contextEnv, renderAgentContext } = require('./agentContext');

// All generated files live under the container-local TMPDIR; the user's agent
// configuration and instruction files are never created or modified.
function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return target; // Missing on this host (unit fixtures); the lexical value still guards.
  }
}

function contains(mount, target) {
  return target === mount || target.startsWith(`${mount}/`);
}

// OpenCode config documents are JSONC; strip comments and trailing commas
// without a dependency while keeping string contents intact.
function stripJsoncComments(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      index += 1;
    } else if (char === '"') {
      inString = true;
      out += char;
      index += 1;
    } else if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
    } else if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 2;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

function stripTrailingCommas(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === ',') {
      let ahead = index + 1;
      while (ahead < text.length && /\s/.test(text[ahead])) ahead += 1;
      if (text[ahead] !== '}' && text[ahead] !== ']') out += char;
    } else out += char;
  }
  return out;
}

function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripJsoncComments(text)));
}

function identity(target) {
  try {
    const stats = fs.statSync(target);
    return `${stats.dev}:${stats.ino}`;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function containsAny(paths, target) {
  return paths.some((base) => contains(base, target));
}

// mountinfo fields: id parent maj:min root mountpoint ... A bind mount
// aliases its source root (possibly a subtree) at the mount point; any other
// mount on the same device whose root is inside a mounted directory is such
// an alias and therefore also a blocked write location.
function parseMountInfo(text, mountedPoints) {
  const entries = text.split('\n').map((line) => line.split(' ')).filter((f) => f.length > 4);
  const aliases = [];
  mountedPoints.forEach((dir) => {
    const self = entries.find((f) => f[4] === dir);
    if (!self) return;
    entries.forEach((f) => {
      if (f !== self && f[2] === self[2] && (f[3] === self[3] || f[3].startsWith(`${self[3]}/`))) {
        aliases.push(f[4]);
      }
    });
  });
  return aliases;
}

function aliasMountPoints(mounted) {
  let text;
  try {
    text = fs.readFileSync('/proc/self/mountinfo', 'utf8');
  } catch (error) {
    return [];
  }
  return parseMountInfo(text, mounted);
}

function assertSafeTarget(file, values) {
  if (!path.posix.isAbsolute(file)) {
    throw new Error('TMPDIR must be an absolute path; cannot write the ssdev agent context');
  }
  const resolved = path.posix.resolve(file);
  const mounts = [values.projectDir, values.appDir]
    .flatMap((mounted) => [mounted, safeRealpath(mounted)]);
  const blocked = [...mounts, ...aliasMountPoints([values.projectDir, values.appDir])];
  if (containsAny(blocked, resolved)) {
    throw new Error('TMPDIR must not point inside the mounted ssdev directories');
  }
  // Bind mounts alias a path without any lexical or symlink trace; realpath
  // cannot see them, so compare device+inode identity instead.
  const mountIdentities = [values.projectDir, values.appDir]
    .map(identity)
    .filter((id) => id !== null);
  // Reject any symbolic link in the path; it could redirect the write into
  // user files or the mounted checkout. Existing ancestors must also resolve
  // (realpath or bind-mount identity) outside the mounted directories.
  const parts = resolved.split('/').filter(Boolean);
  let prefix = '';
  for (let index = 0; index < parts.length; index += 1) {
    prefix += `/${parts[index]}`;
    const stats = fs.lstatSync(prefix, { throwIfNoEntry: false });
    if (stats) {
      if (stats.isSymbolicLink()) {
        throw new Error(`the ssdev agent context path is or passes through a symbolic link: ${prefix}`);
      }
      if (mountIdentities.includes(`${stats.dev}:${stats.ino}`)) {
        throw new Error('the ssdev agent context path is a bind mount of the mounted ssdev directories');
      }
      const real = safeRealpath(prefix);
      if (containsAny(blocked, prefix) || containsAny(mounts, real)) {
        throw new Error('the ssdev agent context path resolves inside the mounted ssdev directories');
      }
    }
  }
  return resolved;
}

function writeContext(agent, env, file) {
  const values = contextEnv(env);
  const content = renderAgentContext(values);
  const target = assertSafeTarget(file, values);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

// OpenCode 2.6.7 resolves relative {file:...} tokens against the config file's
// directory; the relocated copy must therefore carry absolute references.
function rebaseFileRefs(node, baseDir, home) {
  if (typeof node === 'string') {
    return node.replace(/\{file:([^}]+)\}/g, (match, target) => {
      if (target.startsWith('/')) return match;
      if (target.startsWith('~/')) return `{file:${path.posix.join(home, target.slice(2))}}`;
      return `{file:${path.posix.resolve(baseDir, target)}}`;
    });
  }
  if (Array.isArray(node)) return node.map((entry) => rebaseFileRefs(entry, baseDir, home));
  if (node && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, rebaseFileRefs(value, baseDir, home)]),
    );
  }
  return node;
}

// Returns the single shell value the ssdev-agent wrapper exports or injects.
function installAgentContext(agent, env) {
  const tmpRoot = env.TMPDIR || safeRealpath(os.tmpdir().replace(/\/$/, ''));
  const root = path.posix.join(tmpRoot, 'ssdev', 'agent-context');
  if (agent === 'pi') {
    // Pi consumes --append-system-prompt per run: the user agent directory is
    // never written and a trusted project's .pi/APPEND_SYSTEM.md is preserved
    // because the wrapper passes it as a second append (files never combine).
    return { value: writeContext(agent, env, path.posix.join(root, 'pi', 'system.md')) };
  }
  if (agent === 'copilot') {
    // Custom instruction directories only load *.instructions.md files.
    const dir = path.posix.join(root, 'copilot');
    writeContext(agent, env, path.posix.join(dir, 'ssdev.instructions.md'));
    const existing = (env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS || '').split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry && entry !== dir);
    return { value: [dir, ...existing].join(',') };
  }
  if (agent === 'opencode') {
    const contextFile = writeContext(agent, env, path.posix.join(root, 'opencode', 'ssdev-development.md'));
    const configPath = assertSafeTarget(
      path.posix.join(root, 'opencode', 'opencode.json'),
      contextEnv(env),
    );
    let config = {};
    if (env.OPENCODE_CONFIG) {
      // Merge into a container-local copy so the user's config document survives.
      const parsed = parseJsonc(fs.readFileSync(env.OPENCODE_CONFIG, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error(`OPENCODE_CONFIG does not contain a JSON object: ${env.OPENCODE_CONFIG}`);
      }
      config = rebaseFileRefs(parsed, path.posix.dirname(env.OPENCODE_CONFIG), env.HOME || '/home/agent');
    }
    const instructions = (() => {
      if (config.instructions === undefined) return [];
      if (!Array.isArray(config.instructions)) {
        throw new Error('OPENCODE_CONFIG instructions must be an array of files');
      }
      // Dedup keeps an aliased OPENCODE_CONFIG equal to configPath idempotent.
      return config.instructions.filter((entry) => entry !== contextFile);
    })();
    fs.mkdirSync(path.posix.dirname(configPath), { recursive: true });
    // The copy mirrors the user's config document, which may contain secrets.
    fs.writeFileSync(configPath, `${JSON.stringify({ ...config, instructions: [...instructions, contextFile] }, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(configPath, 0o600);
    return { value: configPath };
  }
  throw new Error(`Unknown coding agent: ${agent}`);
}

if (require.main === module) {
  const agent = process.argv[2];
  if (!['pi', 'copilot', 'opencode'].includes(agent)) {
    fs.writeSync(2, 'ssdev-agent: usage: agentStart.js <pi|copilot|opencode>\n');
    process.exit(1);
  }
  let result;
  try {
    result = installAgentContext(agent, process.env);
  } catch (error) {
    fs.writeSync(2, `ssdev-agent: ${error.message}\n`);
    process.exit(1);
  }
  process.stdout.write(`${result.value}\n`);
}

module.exports = { installAgentContext, parseMountInfo };
