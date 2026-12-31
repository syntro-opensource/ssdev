const path = require('path');
const hostEnv = require('./hostEnv');
const hostVolumes = require('./hostVolumes');
const agentUser = require('./agentUser');
const instanceLabels = require('../instanceLabels');
const { configFromArgs } = require('../../commands/moduleConfig');
const { resolveImages } = require('../imageResolution');
const { resolveAgentConfig } = require('../agentConfig');

function agentService(args) {
  const images = resolveImages(args);
  const image = images[args.codingAgent];
  if (!image) throw new Error(`Unknown coding agent: ${args.codingAgent}`);
  const user = agentUser();
  const agentConfig = args.agentConfig || resolveAgentConfig(args.codingAgent);
  const host = hostEnv(args, { includeApache: false });
  const moduleMode = args.mode === 'module';
  const projectDir = moduleMode ? '/workspace/module' : '/var/www/html';
  const appDir = '/var/www/html';
  const vendorDir = `${appDir}/vendor`;
  const service = {
    image,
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
    SSDEV_AGENT_NAME: args.codingAgent,
  };
  if (moduleMode) {
    const commands = path.join(__dirname, '..', '..', 'commands');
    const php = path.join(__dirname, '..', '..', 'php');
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
        source: path.join(php, 'src', 'ModuleProvisioning.php'),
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
  service.volumes.push({
    type: 'bind',
    source: agentConfig.source,
    target: '/opt/ssdev/user-config',
    read_only: true,
  });
  return service;
}

module.exports = agentService;
