const path = require('path');
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const inlinePhpSource = require('../docker/phpSource');
const {
  DEFAULT_MODULE_RECIPE,
  validateModuleDeps,
  validateModuleApp,
  readPackage,
} = require('./moduleConfig');

const PHP_SCRIPT = inlinePhpSource([
  path.join(__dirname, '..', 'php', 'src', 'ModuleProvisioning.php'),
  path.join(__dirname, '..', 'php', 'bin', 'module-provisioning.php'),
]);

function provisioningOptions(config) {
  return {
    ...config,
    // Only provisioning needs root to prepare files for the web server and agent.
    commandOptions: [...(config.commandOptions || []), '--user', 'root'],
    ignoreStdin: true,
  };
}

function provisionModule(args, config, action) {
  if (args.mode !== 'module') return Promise.resolve();
  const moduleApp = validateModuleApp(args['module-app']);
  const overrides = args.agentOverrides || {};
  const explicitModuleApp = Object.prototype.hasOwnProperty.call(overrides, 'moduleApp')
    || Object.prototype.hasOwnProperty.call(overrides, 'module-app');
  const preserveModuleApp = !readPackage(config.cwd || process.cwd()).exists
    && moduleApp === undefined && !explicitModuleApp;
  const payload = {
    action,
    recipe: args.recipe || DEFAULT_MODULE_RECIPE,
    moduleDeps: validateModuleDeps(args['module-deps']),
    moduleApp,
    ...(preserveModuleApp ? { preserveModuleApp: true } : {}),
    ...(args.agent ? { agent: true } : {}),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64');
  return execComposeWithTTY('run', [
    '--rm',
    '--no-deps',
    'host',
    'php',
    '-r',
    PHP_SCRIPT,
    encodedPayload,
  ], provisioningOptions(config));
}

function prepareAgentVolume(args, config) {
  if (args.mode !== 'module') return Promise.resolve();
  const encodedPayload = Buffer.from(JSON.stringify({ action: 'prepare-agent', agent: true })).toString('base64');
  return execComposeWithTTY('run', [
    '--rm',
    '--no-deps',
    'host',
    'php',
    '-r',
    PHP_SCRIPT,
    encodedPayload,
  ], provisioningOptions(config));
}

provisionModule.validateModuleDeps = validateModuleDeps;
provisionModule.validateModuleApp = validateModuleApp;
provisionModule.prepareAgentVolume = prepareAgentVolume;
provisionModule.phpScript = PHP_SCRIPT;
provisionModule.defaultRecipe = DEFAULT_MODULE_RECIPE;
module.exports = provisionModule;
