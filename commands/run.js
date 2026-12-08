const withComposeConfig = require('../docker/withComposeConfig');
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');

/**
 * run - runs a command in a container
 *
 * @param  {type} args the cli args
 * @return {void}
 */
async function run(args) {
  return withComposeConfig(args, async (config) => {
    await provisionModule(args, config, 'ensure');
    config.commandOptions.push('--rm');
    const cmdArgs = [args.container].concat(args['--']);
    return execComposeWithTTY('run', cmdArgs, config);
  });
}
module.exports = run;
