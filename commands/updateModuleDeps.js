const withComposeConfig = require('../docker/withComposeConfig');
const provisionModule = require('./moduleProvisioning');

function updateModuleDeps(args) {
  if (args.mode !== 'module') return Promise.resolve();
  return withComposeConfig(args, (config) => provisionModule(args, config, 'update'));
}

module.exports = updateModuleDeps;
