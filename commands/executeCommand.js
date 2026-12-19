const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');

async function executeCommand(command, args, config) {
  const pipedInput = !process.stdin.isTTY;
  const noTty = pipedInput && process.stdout.isTTY;

  if (command === 'run') {
    const provisioningConfig = pipedInput ? {
      ...config,
      ignoreStdin: true,
      commandOptions: [...config.commandOptions, ...(noTty ? ['-T'] : [])],
    } : config;
    await provisionModule(args, provisioningConfig, 'ensure');
  }

  const commandOptions = [
    ...config.commandOptions,
    ...(command === 'run' ? ['--rm'] : []),
    ...(noTty ? ['-T'] : []),
  ];
  const cmdArgs = [args.container].concat(args['--']);
  return execComposeWithTTY(command, cmdArgs, {
    ...config,
    commandOptions,
    returnStatus: true,
  });
}

module.exports = executeCommand;
