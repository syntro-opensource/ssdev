const withComposeConfig = require('../docker/withComposeConfig');
const provisionModule = require('./moduleProvisioning');

function updateModuleDeps(args) {
  return withComposeConfig({ ...args, skipIfNoInstance: args.mode !== 'module' }, (config, effectiveArgs = args) => (
    effectiveArgs.mode === 'module' ? provisionModule(effectiveArgs, config, 'update') : Promise.resolve()
  ));
}

module.exports = updateModuleDeps;
