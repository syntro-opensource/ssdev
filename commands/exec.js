const withComposeConfig = require('../docker/withComposeConfig');
const executeCommand = require('./executeCommand');

/**
 * exec - execs a command in a container
 *
 * @param  {array} args the cli args
 * @return {void}
 */
function exec(args) {
  return withComposeConfig({ ...args, requireRunning: true }, (config) => (
    executeCommand('exec', args, config)
  ));
}
module.exports = exec;
