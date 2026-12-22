const path = require('path');
const hostEnv = require('./hostEnv');
const hostVolumes = require('./hostVolumes');
const agentUser = require('./agentUser');
const instanceLabels = require('../instanceLabels');
const { configFromArgs } = require('../../commands/moduleConfig');

const images = {
  pi: 'syntrocontainer/ssdev-agent-pi:latest',
  copilot: 'syntrocontainer/ssdev-agent-copilot:latest',
  opencode: 'syntrocontainer/ssdev-agent-opencode:latest',
};

function agentService(args) {
  const image = images[args.codingAgent];
  if (!image) throw new Error(`Unknown coding agent: ${args.codingAgent}`);
  const user = agentUser();
  const host = hostEnv(args, { includeApache: false });
  const service = {
    image,
    labels: instanceLabels(args),
    ...host,
    ...hostVolumes(args, { includeHostUser: false }),
    ...user,
    working_dir: args.mode === 'module' ? '/workspace/module' : '/var/www/html',
    depends_on: ['host'],
  };
  service.environment = { ...host.environment, ...user.environment };
  if (args.mode === 'module') {
    const commands = path.join(__dirname, '..', '..', 'commands');
    const agents = path.join(__dirname, '..', 'agents');
    service.environment = {
      ...service.environment,
      SSDEV_MODULE_MODE: '1',
      SSDEV_MODULE_CONFIG: JSON.stringify(configFromArgs(args)),
      ...(args.agentOverrides
        ? { SSDEV_MODULE_CLI_OVERRIDES: JSON.stringify(args.agentOverrides) } : {}),
    };
    service.volumes = [
      ...service.volumes,
      {
        type: 'bind',
        source: path.join(commands, 'moduleProvisioning.php'),
        target: '/opt/ssdev/moduleProvisioning.php',
        read_only: true,
      },
      {
        type: 'bind',
        source: path.join(commands, 'moduleConfig.js'),
        target: '/opt/ssdev/moduleConfig.js',
        read_only: true,
      },
      {
        type: 'bind',
        source: path.join(agents, 'ssdev-update-module-deps.js'),
        target: '/usr/local/bin/ssdev-update-module-deps',
        read_only: true,
      },
    ];
    // The host provisioning prepares module_data for this supplementary group.
    service.group_add = ['33'];
  }
  return service;
}

agentService.images = images;
module.exports = agentService;
