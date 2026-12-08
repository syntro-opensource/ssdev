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

async function findInstance(directory = process.cwd(), args = {}, includeStopped = false) {
  const output = await docker([
    'ps', ...(includeStopped ? ['--all'] : []), '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
    '--filter', 'label=com.docker.compose.oneoff=False',
    '--format', '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.Label "com.syntro.ssdev.instance"}}',
  ]);
  const marker = agentProjectName(directory);
  const candidates = output.split('\n').map((line) => line.split('\t'))
    .filter(([project, service, label]) => project && ['host', 'database'].includes(service)
      && (!label || label === marker));
  let legacyProject;
  if (candidates.some(([, , label]) => !label)) {
    const root = getRootComposeFile(args);
    try {
      const config = getComposeConfig(args, root);
      legacyProject = await projectName(config);
    } finally {
      root.removeCallback();
    }
  }
  const projects = [...new Set(candidates.filter(([project, , label]) => label === marker
    || project === marker || (!label && project === legacyProject)).map(([project]) => project))];
  if (projects.length > 1) {
    throw new Error('Multiple Compose projects are running in this directory; stop the extra instance before continuing.');
  }
  if (!projects.length) return null;
  return { project: projects[0], agent: projects[0] === agentProjectName(directory) };
}

async function bindings(instance, service, directory = process.cwd()) {
  const ids = await docker([
    'ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
    '--filter', `label=com.docker.compose.project=${instance.project}`,
    '--filter', `label=com.docker.compose.service=${service}`,
    '--filter', 'label=com.docker.compose.oneoff=False', '--format', '{{.ID}}',
  ]);
  if (!ids) throw new Error(`No running ${service} service found in this directory.`);
  const output = await docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', ...ids.split('\n')]);
  const addresses = output.split('\n').flatMap((line) => Object.entries(JSON.parse(line) || {})
    .flatMap(([target, published]) => (published || []).map(({ HostIp, HostPort }) => ({
      host: HostIp, port: HostPort, target: Number(target.split('/')[0]), protocol: target.split('/')[1],
    }))));
  if (!addresses.length) throw new Error(`No published ports found for the ${service} service.`);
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
  if (output && output.split('\n').some((workingDirectory) => workingDirectory !== directory)) {
    throw new Error(`Compose project ${name} is already running in another directory. Use ssdev up --agent to isolate this worktree.`);
  }
}

module.exports = {
  findInstance, requireInstance, bindings, formatAddress, webUrl, assertProjectAvailable,
};
