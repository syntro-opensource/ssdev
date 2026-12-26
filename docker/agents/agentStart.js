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

function assertSafeTarget(file, values) {
  if (!path.posix.isAbsolute(file)) {
    throw new Error('TMPDIR must be an absolute path; cannot write the ssdev agent context');
  }
  const resolved = path.posix.resolve(file);
  const mounts = [values.projectDir, values.appDir]
    .flatMap((mounted) => [mounted, safeRealpath(mounted)]);
  if (mounts.some((mounted) => contains(mounted, resolved))) {
    throw new Error('TMPDIR must not point inside the mounted ssdev directories');
  }
  // Reject any symbolic link in the path; it could redirect the write into
  // user files or the mounted checkout.
  const parts = resolved.split('/').filter(Boolean);
  let prefix = '';
  for (let index = 0; index < parts.length; index += 1) {
    prefix += `/${parts[index]}`;
    const stats = fs.lstatSync(prefix, { throwIfNoEntry: false });
    if (stats && stats.isSymbolicLink()) {
      throw new Error(`the ssdev agent context path is or passes through a symbolic link: ${prefix}`);
    }
  }
  // The first existing ancestor must not resolve into a mounted directory.
  let probe = resolved;
  for (;;) {
    const stats = fs.lstatSync(probe, { throwIfNoEntry: false });
    if (stats) {
      if (stats.isSymbolicLink()) {
        throw new Error(`the ssdev agent context path is or passes through a symbolic link: ${probe}`);
      }
      const real = safeRealpath(probe);
      if (mounts.some((mounted) => contains(mounted, real))) {
        throw new Error('the ssdev agent context path resolves inside the mounted ssdev directories');
      }
      break;
    }
    const parent = path.posix.dirname(probe);
    if (parent === probe) break;
    probe = parent;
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
      .filter(Boolean);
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
      const parsed = JSON.parse(fs.readFileSync(env.OPENCODE_CONFIG, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error(`OPENCODE_CONFIG does not contain a JSON object: ${env.OPENCODE_CONFIG}`);
      }
      config = parsed;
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

module.exports = { installAgentContext };
