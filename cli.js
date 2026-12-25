#!/usr/bin/env node
const { constants } = require('os');
const commands = require('./commands');
const DEFAULT_MODULE_RECIPE = require('./commands/moduleProvisioning').defaultRecipe;
const { cliOverrides, validateModuleDeps } = require('./commands/moduleConfig');
const {
  DEFAULT_IMAGE_HOST,
  DEFAULT_HOST_VERSION,
  DEFAULT_AGENT_IMAGES,
  HOST_CONFIG,
  resolveImages,
  resolveHostWithPrecedence,
  pickHostOptions,
  hostArgs,
} = require('./docker/imageResolution');

const DEFAULT_DB_IMAGE = 'mysql:8-oracle';

function commandStatus(command) {
  return Promise.resolve(command).catch((error) => {
    console.error(error.message || error); // eslint-disable-line no-console
    process.exitCode = error.exitCode || 1;
  });
}

function proxyCommandStatus(command) {
  return command.then(({ exitCode, signal }) => {
    if (signal) {
      // Allow cleanup handlers to re-send the signal before falling back to an exit code.
      process.exitCode = 128 + constants.signals[signal];
      setTimeout(() => {}, 1000);
      process.kill(process.pid, signal);
    } else process.exitCode = exitCode;
  });
}

const GLOBAL_VALUE_OPTIONS = new Set([
  '--image-host', '-h', '--host-version', '--image-db', '-d', '--tz', '--ss-env-type', '--mode', '--recipe',
  '--module-deps', '--module-app', '--ports-host', '--ports-db',
  '--pi-image', '--pi-version', '--copilot-image', '--copilot-version',
  '--opencode-image', '--opencode-version',
]);

function agentCommandIndex(args) {
  const doubleDash = args.indexOf('--');
  const end = doubleDash === -1 ? args.length : doubleDash;
  for (let index = 0; index < end; index += 1) {
    const argument = args[index];
    if (argument === 'agent') return index;
    if (argument.startsWith('--')) {
      const option = argument.split('=')[0];
      const takesValue = !argument.includes('=') && (GLOBAL_VALUE_OPTIONS.has(option)
        || option.startsWith('--module-deps.'));
      if (takesValue && index + 1 < end && !args[index + 1].startsWith('--')) index += 1;
    } else if (argument === '-h' || argument === '-d') {
      if (index + 1 < end && !args[index + 1].startsWith('--')) index += 1;
    } else if (!argument.startsWith('-')) return -1;
  }
  return -1;
}

function withoutDottedAgentOverrides(args, agentIndex) {
  if (agentIndex === -1) return args;
  const normalized = [];
  for (let index = 0; index < agentIndex; index += 1) {
    const argument = args[index];
    if (argument.startsWith('--module-deps.')) {
      if (!argument.includes('=') && index + 1 < agentIndex && !args[index + 1].startsWith('--')) index += 1;
    } else normalized.push(argument);
  }
  return [...normalized, ...args.slice(agentIndex)];
}

function agentParserArgs(args, agentIndex) {
  if (agentIndex === -1) return args;
  const nameIndex = agentIndex + 1;
  if (nameIndex >= args.length || args[nameIndex].startsWith('-')) return args;
  const ttyArgs = [];
  const nativeArgs = [];
  const trailingArgs = args.slice(nameIndex + 1);
  for (let index = 0; index < trailingArgs.length; index += 1) {
    const argument = trailingArgs[index];
    if (argument === '--') {
      nativeArgs.push(...trailingArgs.slice(index + 1));
      break;
    }
    if (argument === '--tty' || argument === '--no-tty') {
      ttyArgs.push(argument);
    } else nativeArgs.push(argument);
  }
  return [...args.slice(0, nameIndex + 1), ...ttyArgs, '--', ...nativeArgs];
}

function explicitHostOptions(args, agentIndex) {
  const doubleDash = args.indexOf('--');
  const end = doubleDash === -1 ? args.length : doubleDash;
  const globalEnd = agentIndex === -1 ? end : Math.min(agentIndex, end);
  const result = {};
  for (let index = 0; index < globalEnd; index += 1) {
    const argument = args[index];
    let name;
    let value;
    if (argument === '--image-host' || argument === '-h') name = 'image-host';
    else if (argument === '--host-version') name = 'host-version';
    else if (argument.startsWith('--image-host=')) {
      name = 'image-host';
      value = argument.slice('--image-host='.length);
    } else if (argument.startsWith('--host-version=')) {
      name = 'host-version';
      value = argument.slice('--host-version='.length);
    } else if (argument.startsWith('-h=')) {
      name = 'image-host';
      value = argument.slice('-h='.length);
    }
    if (name) {
      if (value === undefined) {
        const next = args[index + 1];
        if (index + 1 < globalEnd && !next.startsWith('-')) {
          value = next;
          index += 1;
        }
      }
      if (value !== undefined) result[name] = value;
    }
  }
  return result;
}

function mergeProjectHost(result, config) {
  return { ...result, ...pickHostOptions(config) };
}

const rawArgs = process.argv.slice(2);
const agentIndex = agentCommandIndex(rawArgs);
const normalizedArgs = withoutDottedAgentOverrides(rawArgs, agentIndex);
const parser = require('yargs')(agentParserArgs(normalizedArgs, agentCommandIndex(normalizedArgs))); // eslint-disable-line

parser
  .option('image-host', {
    alias: 'h',
    type: 'string',
    description: 'The repository of the host container (a legacy tag is also accepted)',
    default: DEFAULT_IMAGE_HOST,
  })
  // No static default: a legacy tagged image-host can supply the effective tag.
  .option('host-version', {
    type: 'string',
    description: `The Docker tag of the host container (default: ${DEFAULT_HOST_VERSION})`,
  })
  .option('image-db', {
    alias: 'd',
    type: 'string',
    description: 'The image of the database container',
    default: DEFAULT_DB_IMAGE,
  })
  .option('pi-image', {
    type: 'string',
    description: 'The Pi agent image repository',
    default: DEFAULT_AGENT_IMAGES.pi,
  })
  .option('pi-version', {
    type: 'string',
    description: 'The Pi agent Docker tag (defaults to host-version)',
  })
  .option('copilot-image', {
    type: 'string',
    description: 'The Copilot CLI agent image repository',
    default: DEFAULT_AGENT_IMAGES.copilot,
  })
  .option('copilot-version', {
    type: 'string',
    description: 'The Copilot CLI agent Docker tag (defaults to host-version)',
  })
  .option('opencode-image', {
    type: 'string',
    description: 'The OpenCode agent image repository',
    default: DEFAULT_AGENT_IMAGES.opencode,
  })
  .option('opencode-version', {
    type: 'string',
    description: 'The OpenCode agent Docker tag (defaults to host-version)',
  })
  .option('tz', {
    type: 'string',
    description: 'The timezone of the host and db container',
    default: 'Europe/Zurich',
  })
  .option('ss-env-type', {
    type: 'string',
    description: 'The environment type, either "dev", "test" or "live"',
    default: 'dev',
  })
  .option('mode', {
    type: 'string',
    choices: ['project', 'module'],
    description: 'The development mode',
    default: 'project',
  })
  .option('recipe', {
    type: 'string',
    description: 'The Silverstripe recipe used for module mode',
    default: DEFAULT_MODULE_RECIPE,
  })
  .option('module-deps', {
    description: 'Additional Composer development dependencies for module mode',
    default: {},
  })
  .option('module-app', {
    type: 'string',
    description: 'Relative path to a development app inside the module',
  })
  .option('ports-host', {
    type: 'array',
    description: 'Ports to publish from the host container',
    default: ['80:80'],
  })
  .option('ports-db', {
    type: 'array',
    description: 'Ports to publish from the database container',
    default: ['3306:3306'],
  })
  // .option('use-nfs', {
  //   type: 'boolean',
  //   description: 'flag to enable nfs mount on macOS or Windows systems',
  //   default: false,
  // })
// Serve the devenv
  .command(
    'up',
    'start the devenv',
    (yargs) => yargs.option('agent', { type: 'boolean', default: false, description: 'Isolate this worktree with dynamic loopback ports' }),
    (argv) => commands.serve(argv),
  )
  .command(
    'serve',
    'start the devenv (same as up)',
    (yargs) => yargs.option('agent', { type: 'boolean', default: false, description: 'Isolate this worktree with dynamic loopback ports' }),
    (argv) => commands.serve(argv),
  )
  .command('url', 'print the running web server URL', (yargs) => {}, (argv) => commands.url(argv)) // eslint-disable-line no-unused-vars
  .command('ports', 'show the running web server and database port bindings', (yargs) => {}, (argv) => commands.ports(argv)) // eslint-disable-line no-unused-vars
  .command(
    'status',
    'inspect the environment without changing it',
    (yargs) => yargs.option('json', {
      type: 'boolean',
      default: false,
      description: 'Write a stable JSON status object to stdout',
    }),
    (argv) => commandStatus(commands.status(argv)),
  )
  .command(
    'wait',
    'wait until the environment is ready (default timeout: 120 seconds)',
    (yargs) => yargs.option('timeout', {
      type: 'number',
      default: 120,
      description: 'Maximum time to wait in seconds',
    }),
    (argv) => commandStatus(commands.wait(argv)),
  )
// stop the devenv
  .command(
    'down',
    'stop the devenv',
    (yargs) => {
      yargs.option('volumes', {
        alias: 'v',
        describe: 'remove volumes',
        type: 'boolean',
      });
    },
    (argv) => commands.down(argv),
  )
// pull in container
  .command(
    'pull',
    'pulls newest versions of all containers',
    (yargs) => {}, // eslint-disable-line no-unused-vars
    (argv) => commands.pull(argv),
  )
// build
  .command(
    'build',
    'build new versions of all containers which require build',
    (yargs) => {}, // eslint-disable-line no-unused-vars
    (argv) => commands.build(argv),
  )
// execute a command inside the host container
  .command(
    'run [container]',
    'run a command in the desired service container ("host" by default). Specify the command like so: "ssdev run -- composer require silverstripe/framework"',
    (yargs) => {
      yargs
        .positional('container', {
          describe: 'the service name to execute the command in',
          default: 'host',
          type: 'string',
        })
        .option('--', {
          describe: 'the command to run',
        })
        .demandOption('--', 'Please provide a command using "--"')
      // .array('command')
        .parserConfiguration({
        // 'unknown-options-as-args': true,
          'populate--': true,
        });
    },
    (argv) => proxyCommandStatus(commands.run(argv)),
  )
  // execute a command inside the host container
  .command(
    'exec [container]',
    'exec a command in the desired service container ("host" by default). use like so: "ssdev exec composer -- require silverstripe/framework"',
    (yargs) => {
      yargs
        .positional('container', {
          describe: 'the service name to execute the command in',
          default: 'host',
          type: 'string',
        })
        .option('--', {
          describe: 'the command to run',
        })
        .demandOption('--', 'Please provide a command using "--"')
      // .array('command')
        .parserConfiguration({
        // 'unknown-options-as-args': true,
          'populate--': true,
        });
    },
    (argv) => proxyCommandStatus(commands.exec(argv)),
  )
// run a coding agent in its own Compose service
  .command(
    'agent <name> [args..]',
    'run Pi, Copilot CLI, or OpenCode interactively, or pass arguments for unattended execution',
    (yargs) => yargs
      .positional('name', {
        describe: 'The coding agent to run',
        choices: ['pi', 'copilot', 'opencode'],
        type: 'string',
      })
      .positional('args', {
        describe: 'Arguments passed to the agent',
        type: 'array',
      })
      .option('--', {
        describe: 'Arguments passed to the agent after --',
        type: 'array',
      })
      .option('tty', {
        describe: 'Allocate a TTY for the agent (defaults to stdin detection)',
        type: 'boolean',
      })
      .parserConfiguration({
        'populate--': true,
        'unknown-options-as-args': true,
      }),
    (argv) => proxyCommandStatus(commands.agent({
      ...argv,
      agentOverrides: cliOverrides(rawArgs, { command: 'agent', commandIndex: agentIndex }),
    })),
  )
// Initialize a new project
  .command(
    'init <path>',
    'create a new project using a silverstripe recipe in a new directory',
    (yargs) => {
      yargs.option('recipe', {
        alias: 'r',
        describe: 'specify the recipe to be used',
        default: 'syntro/ssto:^2',
        type: 'string',
      }).option('container', {
        describe: 'specify the container to be used (must contain a composer installation; defaults to the effective host image)',
        type: 'string',
      }).option('ignore-platform-reqs', {
        type: 'boolean',
        description: 'If set, the flag is added to the composer commant. Use of this flag is discouraged, use the composer "config.platform" key.',
      });
      yargs.positional('path', {
        describe: 'where to place the project',
        type: 'string',
      });
    },
    (argv) => commands.init(argv),
  )
// print the generated compose config
  .command(
    'print',
    'Print the generated docker-compose config for use in a file',
    (yargs) => {}, // eslint-disable-line no-unused-vars
    (argv) => commands.print(argv),
  )
  .command(
    'update-module-deps',
    'synchronise and update module-mode Composer dependencies',
    (yargs) => {}, // eslint-disable-line no-unused-vars
    (argv) => commands.updateModuleDeps(argv),
  )
  .strict(true)
  .help('help')
  .scriptName('ssdev')
  .epilogue('provided by Syntro GmbH (https://syntro.ch)')
  .demandCommand()
  .pkgConf('ssdev')
  .middleware((argv) => {
    const cliHost = explicitHostOptions(rawArgs, agentIndex);
    const configObjects = parser.getOptions().configObjects || [];
    const projectHost = configObjects.reduce(mergeProjectHost, {});
    const host = resolveHostWithPrecedence(argv, {
      cli: cliHost,
      project: projectHost,
      sourcesProvided: true,
    });
    const effectiveHostArgs = hostArgs(host);
    Object.assign(argv, {
      'image-host': effectiveHostArgs['image-host'],
      imageHost: effectiveHostArgs['image-host'],
      'host-version': effectiveHostArgs['host-version'],
      hostVersion: effectiveHostArgs['host-version'],
      [HOST_CONFIG]: { cli: cliHost, project: projectHost },
    });
    resolveImages(argv);
    const overrides = cliOverrides(rawArgs, { command: 'agent', commandIndex: agentIndex });
    const result = {};
    if (overrides.recipe !== undefined) result.recipe = overrides.recipe;
    if (overrides.moduleDeps !== undefined) {
      const moduleDeps = {
        ...overrides.moduleDeps,
        ...(overrides.moduleDepsDotted || {}),
      };
      result['module-deps'] = moduleDeps;
      result.moduleDeps = moduleDeps;
    } else if (overrides.moduleDepsDotted !== undefined) {
      const moduleDeps = {
        ...validateModuleDeps(argv['module-deps']),
        ...overrides.moduleDepsDotted,
      };
      result['module-deps'] = moduleDeps;
      result.moduleDeps = moduleDeps;
    }
    if (overrides.moduleApp !== undefined) {
      result['module-app'] = overrides.moduleApp;
      result.moduleApp = overrides.moduleApp;
    }
    if (Object.keys(overrides).length > 0) return result;
    if (argv['module-app'] !== undefined) return result;
    const configs = parser.getOptions().configObjects || [];
    const config = [...configs].reverse().find((item) => Object.prototype.hasOwnProperty.call(item, 'module-app'));
    if (config && config['module-app'] && typeof config['module-app'] === 'object'
      && !Array.isArray(config['module-app']) && Object.keys(config['module-app']).length === 0) {
      return { ...result, 'module-app': config['module-app'] };
    }
    return result;
  }, true)
  .parseAsync()
  .catch((error) => {
    console.error(error.message || error); // eslint-disable-line no-console
    process.exitCode = error.exitCode || 1;
  });
