const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const agentProjectName = require('./agentProjectName');
const configToArgs = require('./execComposeWithTTY/configToArgs');
const composeOptionsToArgs = require('./execComposeWithTTY/composeOptionsToArgs');
const getRootComposeFile = require('./getRootComposeFile');
const getComposeConfig = require('./getComposeConfig');

const execFileAsync = promisify(execFile);

async function docker(args) {
  const { stdout } = await execFileAsync('docker', args);
  return stdout.trim();
}

async function projectName(config) {
  const resolved = await docker(['compose', ...composeOptionsToArgs(config.composeOptions),
    ...configToArgs(config.config), 'config', '--format', 'json']);
  return JSON.parse(resolved).name;
}

function resolvedDirectory(directory) {
  try {
    return fs.realpathSync(directory);
  } catch (error) {
    return path.resolve(directory);
  }
}

async function findInstance(directory = process.cwd(), args = {}, includeStopped = false) {
  const resolved = resolvedDirectory(directory);
  const marker = agentProjectName(resolved);
  const output = await docker([
    'ps', ...(includeStopped ? ['--all'] : []), '--filter', 'label=com.docker.compose.project.working_dir',
    '--filter', 'label=com.docker.compose.oneoff=False',
    '--format', '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.Label "com.syntro.ssdev.instance"}}\t{{.Label "com.docker.compose.project.working_dir"}}\t{{.Label "com.syntro.ssdev.mode"}}\t{{.Label "com.syntro.ssdev.development-mode"}}\t{{.Label "com.syntro.ssdev.host-version"}}\t{{.Label "com.syntro.ssdev.host-image"}}',
  ]);
  const rows = output.split('\n').filter((line) => line.trim()).map((line) => line.split('\t'));
  const candidates = rows.filter(([project, service, label, workingDirectory]) => {
    if (!project || !workingDirectory || !['host', 'database'].includes(service)) return false;
    const owned = label === marker || project === marker;
    return resolvedDirectory(workingDirectory) === resolved && (owned || !label);
  });
  let legacyProject;
  if (candidates.some(([project, , label]) => !label && project !== marker)) {
    const root = getRootComposeFile(args);
    try {
      const config = getComposeConfig(args, root);
      legacyProject = await projectName(config);
    } finally {
      root.removeCallback();
    }
  }
  const projects = [...new Set(candidates.filter(([project, , label]) => (
    label === marker || (!label && (project === marker || project === legacyProject))
  )).map(([project]) => project))];
  if (projects.length > 1) {
    throw new Error('Multiple Compose projects are running in this directory; stop the extra instance before continuing.');
  }
  if (!projects.length) return null;
  const instanceCandidates = candidates.filter(([project]) => project === projects[0]);
  const selected = instanceCandidates[0];
  const versioned = instanceCandidates.find((row) => row[1] === 'host' && (row[6] || row[7]));
  const hostVersion = versioned ? versioned[6] : undefined;
  const hostImage = versioned ? versioned[7] : undefined;
  const agent = selected[4] === 'agent' || (selected[4] !== 'user' && projects[0] === marker);
  const mode = selected[5];
  return {
    project: projects[0],
    agent,
    ...(mode ? { mode } : {}),
    ...(hostVersion ? { hostVersion } : {}),
    ...(hostImage ? { hostImage } : {}),
  };
}

async function bindings(instance, service, directory = process.cwd()) {
  const resolved = resolvedDirectory(directory);
  const output = await docker([
    'ps', '--filter', 'label=com.docker.compose.project.working_dir',
    '--filter', `label=com.docker.compose.project=${instance.project}`,
    '--filter', `label=com.docker.compose.service=${service}`,
    '--filter', 'label=com.docker.compose.oneoff=False',
    '--format', '{{.ID}}\t{{.Label "com.docker.compose.project.working_dir"}}',
  ]);
  const ids = output.split('\n').filter(Boolean).map((line) => line.split('\t'))
    .filter(([, workingDirectory]) => workingDirectory
      && resolvedDirectory(workingDirectory) === resolved)
    .map(([id]) => id);
  if (!ids.length) throw new Error(`No running ${service} service found in this directory.`);
  const ports = await docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', ...ids]);
  const addresses = ports.split('\n').flatMap((line) => Object.entries(JSON.parse(line) || {})
    .flatMap(([target, published]) => (published || []).map(({ HostIp, HostPort }) => ({
      host: HostIp, port: HostPort, target: Number(target.split('/')[0]), protocol: target.split('/')[1],
    }))));
  return addresses;
}

function formatAddress({ host, port }) {
  const hostname = host.includes(':') ? `[${host}]` : host;
  return `${hostname}:${port}`;
}

function webUrl(addresses) {
  const tcp = addresses.filter(({ protocol }) => !protocol || protocol === 'tcp');
  if (!tcp.length) throw new Error('No published TCP port found for the host service.');
  const target = tcp.some((address) => address.target === 80) ? 80
    : Math.min(...tcp.map((address) => address.target || 80));
  const matching = tcp.filter((address) => (address.target || 80) === target);
  const address = matching.find(({ host }) => host === '127.0.0.1')
    || matching.find(({ host }) => host === '0.0.0.0') || matching[0];
  const host = ['0.0.0.0', '::', ''].includes(address.host) ? 'localhost' : address.host;
  const hostname = host.includes(':') ? `[${host}]` : host;
  return `http://${hostname}${address.port === '80' ? '' : `:${address.port}`}`;
}

async function requireInstance(args) {
  const instance = await findInstance(process.cwd(), args);
  if (!instance) throw new Error('No running ssdev instance found in this directory. Run ssdev up first.');
  return instance;
}

async function assertProjectAvailable(config, directory = process.cwd()) {
  const name = await projectName(config);
  const output = await docker(['ps', '--filter', `label=com.docker.compose.project=${name}`,
    '--filter', 'label=com.docker.compose.oneoff=False',
    '--format', '{{.Label "com.docker.compose.project.working_dir"}}']);
  const resolved = resolvedDirectory(directory);
  if (output && output.split('\n').filter(Boolean)
    .some((workingDirectory) => resolvedDirectory(workingDirectory) !== resolved)) {
    throw new Error(`Compose project ${name} is already running in another directory. Use ssdev up --agent to isolate this worktree.`);
  }
}

module.exports = {
  findInstance, requireInstance, bindings, formatAddress, webUrl, assertProjectAvailable,
};
