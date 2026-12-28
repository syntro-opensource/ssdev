const fs = require('fs');
const path = require('path');
const withComposeConfig = require('../docker/withComposeConfig');
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');
const { prepareAgentConfig } = require('../docker/agentConfig');

function warnAboutGitWorktree() {
  const gitPath = path.join(process.cwd(), '.git');
  try {
    if (fs.statSync(gitPath).isFile()) {
      process.stderr.write(
        'Git worktree detected: its .git metadata is not mounted into the agent container.'
        + ' Git commands inside the agent require a regular checkout.\n',
      );
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
}

const executables = {
  pi: 'pi',
  copilot: 'copilot',
  opencode: 'opencode',
};

async function agent(args) {
  warnAboutGitWorktree();
  const agentConfig = prepareAgentConfig(args.name);
  const agentArgs = [
    ...(Array.isArray(args.args) ? args.args : []),
    ...(Array.isArray(args['--']) ? args['--'] : []),
  ];
  return withComposeConfig(
    {
      ...args, agent: true, codingAgent: args.name, agentConfig,
    },
    async (config, effectiveArgs = args) => {
      await provisionModule(effectiveArgs, config, 'ensure');
      await provisionModule.prepareAgentVolume(effectiveArgs, config);
      const noTty = effectiveArgs.tty === false
        || (effectiveArgs.tty === undefined && !process.stdin.isTTY);
      return execComposeWithTTY('run', ['agent', executables[effectiveArgs.name], ...agentArgs], {
        ...config,
        commandOptions: [
          ...config.commandOptions,
          '--rm',
          ...(noTty ? ['-T'] : []),
        ],
        returnStatus: true,
      });
    },
  );
}

module.exports = agent;
