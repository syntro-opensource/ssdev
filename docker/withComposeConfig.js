const fs = require('fs');
const tmp = require('tmp');
const getRootComposeFile = require('./getRootComposeFile');
const getComposeConfig = require('./getComposeConfig');
const { findInstance, assertProjectAvailable } = require('./instance');
const agentProjectName = require('./agentProjectName');

/**
 * This callback type is called `requestCallback` and is displayed as a global symbol.
 *
 * @callback commandCallback
 * @param {Object} config
 */

/**
 * withComposeConfig - executes the callback with a generated config
 * for docker compose.
 *
 * The config is created specifically for the users operating system
 * with specific volume and permission definitions and can be used in
 * any docker-compose call. After executing the callback, the generated
 * compose configuration is cleaned up
 *
 * @param  {Object}          args     the args supplied to the command
 * @param  {commandCallback} callback the function executed with the generated config
 */
async function withComposeConfig(args, callback) {
  let instance = await findInstance(process.cwd(), args);
  if (!instance && args.allowStopped) instance = await findInstance(process.cwd(), args, true);
  if ((args.requireRunning || args.allowStopped) && !instance) {
    throw new Error(`No ${args.allowStopped ? '' : 'running '}ssdev instance found in this directory. Run ssdev up first.`);
  }
  if (args.starting && instance && instance.agent !== !!args.agent) {
    throw new Error('An instance is already running in the other mode. Run ssdev down before switching modes.');
  }
  const agent = instance ? instance.agent : !!args.agent;
  const rootComposeFile = getRootComposeFile(args);
  const config = getComposeConfig(args, rootComposeFile);
  let override;
  try {
    if (args.starting && !instance && !agent) await assertProjectAvailable(config);
    if (instance || agent) {
      config.composeOptions.push(['--project-name', instance ? instance.project : agentProjectName(process.cwd())]);
    }
    if (agent) {
      override = tmp.fileSync();
      const project = instance ? instance.project : agentProjectName(process.cwd());
      const moduleVolume = args.mode === 'module'
        ? `  module_data:\n    name: ${project}_module_data\n    external: false\n` : '';
      fs.writeFileSync(override.name, `services:\n  host:\n    ports: !override\n      - target: 80\n        host_ip: 127.0.0.1\n  database:\n    ports: !override\n      - target: 3306\n        host_ip: 127.0.0.1\nvolumes:\n  db_data:\n    name: ${project}_db_data\n    external: false\n${moduleVolume}`);
      config.config.push(override.name);
    }
    return await callback(config);
  } finally {
    if (override) override.removeCallback();
    rootComposeFile.removeCallback();
  }
}

module.exports = withComposeConfig;
