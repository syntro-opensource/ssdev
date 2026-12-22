#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function fail(message) {
  console.error(`ssdev-update-module-deps: ${message}`); // eslint-disable-line no-console
  process.exit(1);
}

if (process.env.SSDEV_MODULE_MODE !== '1') {
  fail('available only for agents started by ssdev in module mode');
}

const moduleRoot = process.env.SSDEV_MODULE_ROOT || '/workspace/module';
const instanceRoot = process.env.SSDEV_INSTANCE_ROOT || '/var/www/html';
const configPath = '/opt/ssdev/moduleConfig.js';
const { resolveModuleConfig } = fs.existsSync(configPath)
  ? require(configPath) // eslint-disable-line global-require, import/no-dynamic-require
  : require('../../commands/moduleConfig'); // eslint-disable-line global-require

function environmentJson(name) {
  if (!process.env[name]) return {};
  try {
    return JSON.parse(process.env[name]);
  } catch (error) {
    fail(`${name} must contain JSON: ${error.message}`);
  }
  return {};
}

let config;
try {
  config = resolveModuleConfig(moduleRoot, {
    fallback: environmentJson('SSDEV_MODULE_CONFIG'),
    overrides: environmentJson('SSDEV_MODULE_CLI_OVERRIDES'),
  });
} catch (error) {
  fail(error.message);
}

const payload = {
  action: 'update',
  root: instanceRoot,
  moduleManifest: path.join(moduleRoot, 'composer.json'),
  recipe: config.recipe,
  moduleDeps: config.moduleDeps,
  moduleApp: config.moduleApp,
  requireInitialized: true,
  agent: true,
  ...(config.preserveModuleApp ? { preserveModuleApp: true } : {}),
};
const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64');
const result = spawnSync('php', ['/opt/ssdev/moduleProvisioning.php', encodedPayload], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    COMPOSER_HOME: path.join(process.env.HOME || '/tmp', '.composer'),
  },
});
if (result.error) fail(result.error.message);
process.exit(result.status === null ? 1 : result.status);
