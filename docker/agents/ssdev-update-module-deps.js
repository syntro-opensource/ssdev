#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DEFAULT_RECIPE = 'silverstripe/installer:^6';

function fail(message) {
  console.error(`ssdev-update-module-deps: ${message}`); // eslint-disable-line no-console
  process.exit(1);
}

if (process.env.SSDEV_MODULE_MODE !== '1') {
  fail('available only for agents started by ssdev in module mode');
}

const moduleRoot = process.env.SSDEV_MODULE_ROOT || '/workspace/module';
const instanceRoot = process.env.SSDEV_INSTANCE_ROOT || '/var/www/html';
const requiredFiles = [
  '.ssdev-initialized',
  '.ssdev-base-composer.json',
  'composer.json',
  'vendor/autoload.php',
];
const missing = requiredFiles.filter((file) => !fs.existsSync(path.join(instanceRoot, file)));
if (missing.length > 0) {
  fail(`the Silverstripe instance is not initialized (missing ${missing.join(', ')})`);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(moduleRoot, 'package.json'), 'utf8'));
} catch (error) {
  fail(`cannot read ${path.join(moduleRoot, 'package.json')}: ${error.message}`);
}
const config = manifest.ssdev || {};
const moduleDeps = config['module-deps'] || {};
if (typeof moduleDeps !== 'object' || Array.isArray(moduleDeps)) {
  fail('ssdev.module-deps must be an object of package names to version constraints');
}
const invalidEntry = Object.entries(moduleDeps).find(([name, constraint]) => (
  !name.trim() || typeof constraint !== 'string' || !constraint.trim()
));
if (invalidEntry) fail('each ssdev.module-deps entry needs a package name and non-empty constraint');
const recipe = config.recipe || DEFAULT_RECIPE;
if (typeof recipe !== 'string' || !recipe.trim()) fail('ssdev.recipe must be a non-empty string');
const moduleApp = config['module-app'];
if (moduleApp !== undefined && (typeof moduleApp !== 'string' || !moduleApp.trim())) {
  fail('ssdev.module-app must be a non-empty relative path');
}

const payload = {
  action: 'update',
  root: instanceRoot,
  moduleManifest: path.join(moduleRoot, 'composer.json'),
  recipe,
  moduleDeps,
  moduleApp,
};
const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64');
const result = spawnSync('php', ['/opt/ssdev/moduleProvisioning.php', encodedPayload], {
  stdio: 'inherit',
  env: { ...process.env, COMPOSER_HOME: '/home/agent/.composer' },
});
if (result.error) fail(result.error.message);
process.exit(result.status === null ? 1 : result.status);
