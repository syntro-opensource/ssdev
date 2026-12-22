const hostEnv = require('./hostEnv');
const hostVolumes = require('./hostVolumes');

const images = {
  pi: 'syntrocontainer/ssdev-agent-pi:latest',
  copilot: 'syntrocontainer/ssdev-agent-copilot:latest',
  opencode: 'syntrocontainer/ssdev-agent-opencode:latest',
};

function agentService(args) {
  const image = images[args.codingAgent];
  if (!image) throw new Error(`Unknown coding agent: ${args.codingAgent}`);
  const service = {
    image,
    ...hostEnv(args),
    ...hostVolumes(args),
    working_dir: args.mode === 'module' ? '/workspace/module' : '/var/www/html',
    depends_on: ['host'],
  };
  if (args.mode === 'module') {
    service.environment = { ...service.environment, SSDEV_MODULE_MODE: '1' };
    // The host provisioning prepares module_data for this supplementary group.
    service.group_add = ['33'];
  }
  return service;
}

agentService.images = images;
module.exports = agentService;
