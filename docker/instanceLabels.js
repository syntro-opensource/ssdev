const agentProjectName = require('./agentProjectName');
const { resolveHost } = require('./imageResolution');

module.exports = (args) => {
  const host = resolveHost(args);
  return {
    'com.syntro.ssdev.instance': agentProjectName(process.cwd()),
    'com.syntro.ssdev.mode': args.agent ? 'agent' : 'user',
    'com.syntro.ssdev.development-mode': args.mode === 'module' ? 'module' : 'project',
    'com.syntro.ssdev.host-version': host.version,
    'com.syntro.ssdev.host-image': `${host.repository}:${host.version}`,
  };
};
