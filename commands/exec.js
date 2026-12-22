const withComposeConfig = require('../docker/withComposeConfig');
const executeCommand = require('./executeCommand');

/**
 * exec - execs a command in a container
 *
 * @param  {array} args the cli args
 * @return {void}
 */
function exec(args) {
  return withComposeConfig({ ...args, requireRunning: true }, (config, effectiveArgs = args) => (
    executeCommand('exec', effectiveArgs, config)
  ));
}
module.exports = exec;
