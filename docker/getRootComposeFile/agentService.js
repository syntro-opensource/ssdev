const path = require('path');
const hostEnv = require('./hostEnv');
const hostVolumes = require('./hostVolumes');
const agentUser = require('./agentUser');
const instanceLabels = require('../instanceLabels');
const { configFromArgs } = require('../../commands/moduleConfig');
const { resolveImages } = require('../imageResolution');

function agentService(args) {
  const images = resolveImages(args);
  const image = images[args.codingAgent];
  if (!image) throw new Error(`Unknown coding agent: ${args.codingAgent}`);
  const user = agentUser();
  const host = hostEnv(args, { includeApache: false });
  const moduleMode = args.mode === 'module';
  const projectDir = moduleMode ? '/workspace/module' : '/var/www/html';
  const appDir = '/var/www/html';
  const vendorDir = `${appDir}/vendor`;
  const service = {
    image,
    // Writes the generated development context before execing the agent CLI.
    entrypoint: ['/usr/local/bin/ssdev-agent'],
    labels: instanceLabels(args),
    ...host,
    ...hostVolumes(args, { includeHostUser: false }),
    ...user,
    working_dir: projectDir,
    depends_on: ['host'],
  };
  service.environment = {
    ...host.environment,
    ...user.environment,
    SSDEV_MODE: moduleMode ? 'module' : 'project',
    SSDEV_PROJECT_DIR: projectDir,
    SSDEV_APP_DIR: appDir,
    SSDEV_VENDOR_DIR: vendorDir,
    SSDEV_BIN_DIR: `${vendorDir}/bin`,
    SSDEV_APP_URL: 'http://host',
  };
  // Mounted from the active ssdev installation so cached or custom agent
  // images never miss the entrypoint, mirroring the module provisioner mounts.
  const agentsDir = path.join(__dirname, '..', 'agents');
  service.volumes = [
    ...service.volumes,
    ...[
      ['ssdev-agent.sh', '/usr/local/bin/ssdev-agent'],
      ['agentStart.js', '/opt/ssdev/agents/agentStart.js'],
      ['agentContext.js', '/opt/ssdev/agents/agentContext.js'],
    ].map(([file, target]) => ({
      type: 'bind', source: path.join(agentsDir, file), target, read_only: true,
    })),
  ];
  if (moduleMode) {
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

module.exports = agentService;
