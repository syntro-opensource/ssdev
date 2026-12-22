const fs = require('fs');
const path = require('path');
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const {
  DEFAULT_MODULE_RECIPE,
  validateModuleDeps,
  validateModuleApp,
  readPackage,
} = require('./moduleConfig');

const PHP_SCRIPT = fs.readFileSync(path.join(__dirname, 'moduleProvisioning.php'), 'utf8')
  .replace(/^<\?php\s*/, '');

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
  ], { ...config, ignoreStdin: true });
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
  ], { ...config, ignoreStdin: true });
}

provisionModule.validateModuleDeps = validateModuleDeps;
provisionModule.validateModuleApp = validateModuleApp;
provisionModule.prepareAgentVolume = prepareAgentVolume;
provisionModule.phpScript = PHP_SCRIPT;
provisionModule.defaultRecipe = DEFAULT_MODULE_RECIPE;
module.exports = provisionModule;
