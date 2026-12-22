const withComposeConfig = require('../docker/withComposeConfig');
const executeCommand = require('./executeCommand');

/**
 * run - runs a command in a container
 *
 * @param  {type} args the cli args
 * @return {void}
 */
async function run(args) {
  return withComposeConfig(args, (config, effectiveArgs = args) => executeCommand('run', effectiveArgs, config));
}
module.exports = run;
