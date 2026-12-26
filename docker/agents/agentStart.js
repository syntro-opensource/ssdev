#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { contextEnv, renderAgentContext } = require('./agentContext');

// shortcut: these files are ssdev-owned inside the container-local HOME/TMPDIR
// and are rewritten on every agent start; revisit when #215 persists agent
// configuration directories.
const integrations = {
  pi: (env) => ({ file: path.join(env.HOME, '.pi', 'agent', 'APPEND_SYSTEM.md') }),
  copilot: (env) => {
    const dir = path.join(env.TMPDIR || '/tmp', 'ssdev', 'agent-context', 'copilot');
    return { dir, file: path.join(dir, 'AGENTS.md') };
  },
  opencode: (env) => ({ file: path.join(env.HOME, '.config', 'opencode', 'AGENTS.md') }),
};

function installAgentContext(agent, env) {
  const integration = integrations[agent];
  if (!integration) throw new Error(`Unknown coding agent: ${agent}`);
  if (agent !== 'copilot' && !env.HOME) {
    throw new Error('HOME is not set; cannot write the ssdev agent context');
  }
  const values = contextEnv(env);
  const content = renderAgentContext(values);
  const target = integration(env);
  if (!path.isAbsolute(target.file)) {
    throw new Error('HOME and TMPDIR must be absolute paths; cannot write the ssdev agent context');
  }
  // Overrides must not redirect the generated files into the mounted checkout or app.
  const resolved = path.posix.resolve(target.file);
  [values.projectDir, values.appDir].forEach((mounted) => {
    if (resolved === mounted || resolved.startsWith(`${mounted}/`)) {
      throw new Error('HOME and TMPDIR must not point inside the mounted ssdev directories');
    }
  });
  // Never write through a pre-existing symlink; it could point into the checkout.
  const existing = fs.lstatSync(target.file, { throwIfNoEntry: false });
  if (existing && existing.isSymbolicLink()) {
    throw new Error('the ssdev agent context path is a symbolic link; refusing to write');
  }
  fs.mkdirSync(target.dir || path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, content);
  return { agent, file: target.file };
}

if (require.main === module) {
  const agent = process.argv[2];
  if (!agent || !integrations[agent]) {
    fs.writeSync(2, `ssdev-agent: usage: agentStart.js <${Object.keys(integrations).join('|')}>\n`);
    process.exit(1);
  }
  let result;
  try {
    result = installAgentContext(agent, process.env);
  } catch (error) {
    fs.writeSync(2, `ssdev-agent: ${error.message}; starting without the generated context\n`);
    process.exit(0);
  }
  if (result.agent === 'copilot') process.stdout.write(`${path.dirname(result.file)}\n`);
}

module.exports = { installAgentContext };
