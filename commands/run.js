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
    // Provisioning must not consume piped input intended for the user's command.
    const pipedInput = !process.stdin.isTTY;
    const noTty = pipedInput && process.stdout.isTTY;
    const provisioningConfig = pipedInput ? {
      ...config,
      ignoreStdin: true,
      commandOptions: [...config.commandOptions, ...(noTty ? ['-T'] : [])],
    } : config;
    await provisionModule(args, provisioningConfig, 'ensure');
    config.commandOptions.push('--rm');
    if (noTty) config.commandOptions.push('-T');
    const cmdArgs = [args.container].concat(args['--']);
    return execComposeWithTTY('run', cmdArgs, { ...config, returnStatus: true });
  });
}
module.exports = run;
