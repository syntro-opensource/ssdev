const withComposeConfig = require('../docker/withComposeConfig');
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');

const executables = {
  pi: 'pi',
  copilot: 'copilot',
  opencode: 'opencode',
};

async function agent(args) {
  const agentArgs = [
    ...(Array.isArray(args.args) ? args.args : []),
    ...(Array.isArray(args['--']) ? args['--'] : []),
  ];
  return withComposeConfig({ ...args, agent: false, codingAgent: args.name }, async (config) => {
    await provisionModule(args, config, 'ensure');
    await provisionModule.prepareAgentVolume(args, config);
    const noTty = agentArgs.length > 0 || !process.stdin.isTTY;
    return execComposeWithTTY('run', ['agent', executables[args.name], ...agentArgs], {
      ...config,
      commandOptions: [
        ...config.commandOptions,
        '--rm',
        ...(noTty ? ['-T'] : []),
      ],
      returnStatus: true,
    });
  });
}

module.exports = agent;
