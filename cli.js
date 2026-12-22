#!/usr/bin/env node
const { constants } = require('os');
const commands = require('./commands');
const DEFAULT_MODULE_RECIPE = require('./commands/moduleProvisioning').defaultRecipe;

const DEFAULT_HOST_IMAGE = 'syntrocontainer/silverstripe-dev:8.4-apache';
const DEFAULT_DB_IMAGE = 'mysql:8-oracle';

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

const parser = require('yargs')(process.argv.slice(2)); // eslint-disable-line

parser
  .option('image-host', {
    alias: 'h',
    type: 'string',
    description: 'The image of the host container',
    default: DEFAULT_HOST_IMAGE,
  })
  .option('image-db', {
    alias: 'd',
    type: 'string',
    description: 'The image of the database container',
    default: DEFAULT_DB_IMAGE,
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
      .parserConfiguration({
        'populate--': true,
        'unknown-options-as-args': true,
      }),
    (argv) => proxyCommandStatus(commands.agent(argv)),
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
        describe: 'specify the container to be used (must contain a composer installation)',
        default: DEFAULT_HOST_IMAGE,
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
    if (argv['module-app'] !== undefined) return {};
    const configs = parser.getOptions().configObjects || [];
    const config = [...configs].reverse().find((item) => Object.prototype.hasOwnProperty.call(item, 'module-app'));
    if (config && config['module-app'] && typeof config['module-app'] === 'object'
      && !Array.isArray(config['module-app']) && Object.keys(config['module-app']).length === 0) {
      return { 'module-app': config['module-app'] };
    }
    return {};
  }, true)
  .parseAsync()
  .catch((error) => {
    console.error(error.message || error); // eslint-disable-line no-console
    process.exitCode = 1;
  });
