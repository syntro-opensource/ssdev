const fs = require('fs');
const path = require('path');
const execComposeWithTTY = require('../docker/execComposeWithTTY');

const DEFAULT_MODULE_RECIPE = 'silverstripe/installer:^6';
const PHP_SCRIPT = fs.readFileSync(path.join(__dirname, 'moduleProvisioning.php'), 'utf8')
  .replace(/^<\?php\s*/, '');

function validateModuleDeps(moduleDeps) {
  if (moduleDeps === undefined || moduleDeps === null) return {};
  if (typeof moduleDeps !== 'object' || Array.isArray(moduleDeps)) {
    throw new TypeError('ssdev.module-deps must be an object of package names to version constraints.');
  }
  const invalidEntry = Object.entries(moduleDeps).find(([name, constraint]) => (
    !name.trim() || typeof constraint !== 'string' || !constraint.trim()
  ));
  if (invalidEntry) {
    throw new TypeError('Each ssdev.module-deps entry must have a package name and non-empty string constraint.');
  }
  return moduleDeps;
}

function provisionModule(args, config, action) {
  if (args.mode !== 'module') return Promise.resolve();
  const moduleApp = args['module-app'];
  if (moduleApp !== undefined && (typeof moduleApp !== 'string' || !moduleApp.trim())) {
    throw new TypeError('ssdev.module-app must be a non-empty relative path within the module repository.');
  }
  const payload = {
    action,
    recipe: args.recipe || DEFAULT_MODULE_RECIPE,
    moduleDeps: validateModuleDeps(args['module-deps']),
    moduleApp,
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
  ], config);
}

function prepareAgentVolume(args, config) {
  if (args.mode !== 'module') return Promise.resolve();
  const encodedPayload = Buffer.from(JSON.stringify({ action: 'prepare-agent' })).toString('base64');
  return execComposeWithTTY('run', [
    '--rm',
    '--no-deps',
    'host',
    'php',
    '-r',
    PHP_SCRIPT,
    encodedPayload,
  ], config);
}

provisionModule.validateModuleDeps = validateModuleDeps;
provisionModule.prepareAgentVolume = prepareAgentVolume;
provisionModule.phpScript = PHP_SCRIPT;
provisionModule.defaultRecipe = DEFAULT_MODULE_RECIPE;
module.exports = provisionModule;
