const agentProjectName = require('./agentProjectName');
const { resolveHostVersion } = require('./imageResolution');

module.exports = (args) => ({
  'com.syntro.ssdev.instance': agentProjectName(process.cwd()),
  'com.syntro.ssdev.mode': args.agent ? 'agent' : 'user',
  'com.syntro.ssdev.development-mode': args.mode === 'module' ? 'module' : 'project',
  'com.syntro.ssdev.host-version': resolveHostVersion(args),
});
