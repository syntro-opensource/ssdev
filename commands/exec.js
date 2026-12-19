const withComposeConfig = require('../docker/withComposeConfig');
const execComposeWithTTY = require('../docker/execComposeWithTTY');

/**
 * exec - execs a command in a container
 *
 * @param  {array} args the cli args
 * @return {void}
 */
function exec(args) {
  return withComposeConfig({ ...args, requireRunning: true }, (config) => {
    if (!process.stdin.isTTY && process.stdout.isTTY) config.commandOptions.push('-T');
    const cmdArgs = [args.container].concat(args['--']);
    // console.log(config);
    // return compose.exec(args.container, args['--'], config);
    return execComposeWithTTY('exec', cmdArgs, { ...config, returnStatus: true });
  });
}
module.exports = exec;
