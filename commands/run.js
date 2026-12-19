const withComposeConfig = require('../docker/withComposeConfig');
const executeCommand = require('./executeCommand');

/**
 * run - runs a command in a container
 *
 * @param  {type} args the cli args
 * @return {void}
 */
async function run(args) {
  return withComposeConfig(args, (config) => executeCommand('run', args, config));
}
module.exports = run;
