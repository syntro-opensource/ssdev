#!/usr/bin/env node
const fs = require('fs');
const { constants } = require('os');
const { spawnSync } = require('child_process');

const HELP = `ssdev container-internal command proxy

Usage:
  ssdev run -- <command> [args...]
  ssdev exec -- <command> [args...]
  ssdev run host -- <command> [args...]
  ssdev exec host -- <command> [args...]
  ssdev update-module-deps
  ssdev url
  ssdev --help

run and exec execute directly in the current agent container, using
SSDEV_APP_DIR as the working directory. The optional host argument is an
alias and does not start or access another container. No Docker, Docker
Compose, or Docker socket access is required.

Project and module modes both use SSDEV_APP_DIR for application commands.
In module mode, SSDEV_PROJECT_DIR remains the caller's module directory;
project mode defaults to the application directory. update-module-deps is
available only in module mode. url prints the internally reachable
SSDEV_APP_URL.
`;

function fail(message, status = 1) {
  process.stderr.write(`ssdev: ${message}\n`);
  process.exit(status);
}

function validateMode() {
  const mode = process.env.SSDEV_MODE;
  if (mode !== 'project' && mode !== 'module') {
    fail("SSDEV_MODE must be either 'project' or 'module' in an ssdev agent container");
  }
  return mode;
}

function applicationDirectory() {
  validateMode();
  const appDir = process.env.SSDEV_APP_DIR;
  if (!appDir) fail('SSDEV_APP_DIR is not set; cannot determine the application directory');
  let stats;
  try {
    stats = fs.statSync(appDir);
  } catch (error) {
    fail(`SSDEV_APP_DIR does not name an accessible directory: ${appDir}`);
  }
  if (!stats.isDirectory()) fail(`SSDEV_APP_DIR does not name a directory: ${appDir}`);
  return appDir;
}

function propagateResult(result, command) {
  if (result.error) {
    const status = result.error.code === 'ENOENT' ? 127 : 1;
    fail(`could not execute '${command}': ${result.error.message}`, status);
  }
  if (result.signal) {
    const signalNumber = constants.signals[result.signal];
    process.exitCode = 128 + (signalNumber || 1);
    // Match the host CLI: allow cleanup handlers to re-send the signal.
    setTimeout(() => {}, 1000);
    process.kill(process.pid, result.signal);
    return;
  }
  process.exit(result.status === null ? 1 : result.status);
}

function runProcess(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: process.env,
    stdio: 'inherit',
  });
  propagateResult(result, command);
}

function execute(args, commandName) {
  if (!args.length) fail(`missing command; use 'ssdev ${commandName} -- <command>'`);
  let separator = 0;
  if (args[separator] === 'host') separator += 1;
  if (args[separator] !== '--' && args.slice(separator).includes('--')) {
    fail(`the service '${args[separator]}' is not available inside an ssdev agent container; only the current agent container and the host alias are supported`);
  }
  if (args[separator] !== '--') {
    fail(`missing '--' before the command; use 'ssdev ${commandName} -- <command>'`);
  }
  const commandArgs = args.slice(separator + 1);
  if (!commandArgs.length) fail(`missing command; use 'ssdev ${commandName} -- <command>'`);
  runProcess(commandArgs[0], commandArgs.slice(1), { cwd: applicationDirectory() });
}

function updateModuleDeps(args) {
  if (args.length) fail('update-module-deps does not accept arguments');
  if (validateMode() !== 'module') {
    fail('update-module-deps is only available in module mode; project mode has no module dependencies to update');
  }
  runProcess('ssdev-update-module-deps', [], { cwd: process.cwd() });
}

function printUrl(args) {
  if (args.length) fail('url does not accept arguments');
  const url = process.env.SSDEV_APP_URL;
  if (!url) fail('SSDEV_APP_URL is not set; cannot determine the application URL');
  let parsed;
  try {
    parsed = new URL(url);
  } catch (error) {
    fail(`SSDEV_APP_URL is not a valid URL: ${url}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    fail(`SSDEV_APP_URL must be an HTTP(S) URL: ${url}`);
  }
  process.stdout.write(`${url}\n`);
}

function unsupported(command) {
  if (['up', 'serve', 'down', 'build', 'pull'].includes(command)) {
    fail(`The command 'ssdev ${command}' is not available inside an ssdev agent container.\n\nContainer lifecycle management must be performed from the host machine.`);
  }
  fail(`The command 'ssdev ${command}' is not available inside an ssdev agent container.\n\nSupported commands are run, exec, update-module-deps, and url.`);
}

function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    process.stderr.write(`ssdev: missing command\n\n${HELP}`);
    process.exit(1);
  }
  const [command, ...rest] = args;
  if (['--help', '-h', 'help'].includes(command)) {
    process.stdout.write(HELP);
    return;
  }
  if (command === 'run' || command === 'exec') {
    execute(rest, command);
    return;
  }
  if (command === 'update-module-deps') {
    updateModuleDeps(rest);
    return;
  }
  if (command === 'url') {
    printUrl(rest);
    return;
  }
  unsupported(command);
}

main();
