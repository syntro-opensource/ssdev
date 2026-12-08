const { execFile } = require('child_process');
const { promisify } = require('util');
const agentProjectName = require('./agentProjectName');
const configToArgs = require('./execComposeWithTTY/configToArgs');
const composeOptionsToArgs = require('./execComposeWithTTY/composeOptionsToArgs');

const execFileAsync = promisify(execFile);

async function docker(args) {
  const { stdout } = await execFileAsync('docker', args);
  return stdout.trim();
}

async function findInstance(directory = process.cwd()) {
  const output = await docker([
    'ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
    '--filter', 'label=com.docker.compose.oneoff=False',
    '--format', '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}',
  ]);
  const projects = [...new Set(output.split('\n').map((line) => line.split('\t'))
    .filter(([project, service]) => project && ['host', 'database'].includes(service))
    .map(([project]) => project))];
  if (projects.length > 1) {
    throw new Error('Multiple Compose projects are running in this directory; stop the extra instance before continuing.');
  }
  if (!projects.length) return null;
  return { project: projects[0], agent: projects[0] === agentProjectName(directory) };
}

async function bindings(instance, service, port, directory = process.cwd()) {
  const ids = await docker([
    'ps', '--filter', `label=com.docker.compose.project.working_dir=${directory}`,
    '--filter', `label=com.docker.compose.project=${instance.project}`,
    '--filter', `label=com.docker.compose.service=${service}`,
    '--filter', 'label=com.docker.compose.oneoff=False', '--format', '{{.ID}}',
  ]);
  if (!ids) throw new Error(`No running ${service} service found in this directory.`);
  const output = await docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', ...ids.split('\n')]);
  const addresses = output.split('\n').flatMap((line) => (JSON.parse(line) || {})[`${port}/tcp`] || []);
  if (!addresses.length) throw new Error(`No published TCP port ${port} found for the ${service} service.`);
  return addresses.map(({ HostIp, HostPort }) => ({ host: HostIp, port: HostPort }));
}

function formatAddress({ host, port }) {
  const hostname = host.includes(':') ? `[${host}]` : host;
  return `${hostname}:${port}`;
}

function webUrl(addresses) {
  const address = addresses.find(({ host }) => host === '127.0.0.1')
    || addresses.find(({ host }) => host === '0.0.0.0') || addresses[0];
  const host = ['0.0.0.0', '::', ''].includes(address.host) ? 'localhost' : address.host;
  const hostname = host.includes(':') ? `[${host}]` : host;
  return `http://${hostname}${address.port === '80' ? '' : `:${address.port}`}`;
}

async function requireInstance() {
  const instance = await findInstance();
  if (!instance) throw new Error('No running ssdev instance found in this directory. Run ssdev up first.');
  return instance;
}

async function assertProjectAvailable(config, directory = process.cwd()) {
  const resolved = await docker(['compose', ...composeOptionsToArgs(config.composeOptions),
    ...configToArgs(config.config), 'config', '--format', 'json']);
  const { name } = JSON.parse(resolved);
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
