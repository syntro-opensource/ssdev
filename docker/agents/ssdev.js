#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { constants } = require('os');
const { spawn } = require('child_process');

const LOCAL_UPDATER = path.join(__dirname, 'ssdev-update-module-deps');
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

const HELP = `ssdev container-internal command proxy

Usage:
  ssdev run -- <command> [args...]
  ssdev exec -- <command> [args...]
  ssdev run host -- <command> [args...]
  ssdev exec host -- <command> [args...]
  ssdev update-module-deps
  ssdev url
  ssdev --help
  ssdev help

run and exec execute directly in the current agent container, using
SSDEV_APP_DIR as the working directory. The optional host argument is an
alias and does not start or access another container. No Docker, Docker
Compose, or Docker socket access is required. SIGINT, SIGTERM, and SIGHUP
sent to the proxy are forwarded to the executed command.

Project and module modes both use SSDEV_APP_DIR for application commands.
SSDEV_PROJECT_DIR is inherited from the agent environment and identifies
the module directory in module mode; the proxy does not change it. Project
mode defaults to the application directory. update-module-deps is available
only in module mode. url prints the internally reachable SSDEV_APP_URL.
`;

function fail(message, status = 1) {
  fs.writeSync(2, `ssdev: ${message}\n`);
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
  let effectiveAppDir;
  try {
    stats = fs.statSync(appDir);
    effectiveAppDir = fs.realpathSync(appDir);
  } catch (error) {
    fail(`SSDEV_APP_DIR does not name an accessible directory: ${appDir}`);
  }
  if (!stats.isDirectory()) fail(`SSDEV_APP_DIR does not name a directory: ${appDir}`);
  return effectiveAppDir;
}

function propagateResult(result, command) {
  if (result.error) {
    let status = 1;
    if (result.error.code === 'ENOENT') status = 127;
    if (result.error.code === 'EACCES') status = 126;
    fail(`could not execute '${command}': ${result.error.message}`, status);
  }
  const { signal } = result;
  if (signal) {
    const signalNumber = constants.signals[signal];
    if (!signalNumber) fail(`cannot propagate unknown signal '${signal}'`);
    process.exitCode = 128 + signalNumber;
    if (signal === 'SIGPIPE') {
      process.exit(process.exitCode);
      return;
    }
    // Match the host CLI: allow cleanup handlers to re-send the signal.
    setTimeout(() => {}, 1000);
    process.kill(process.pid, signal);
    return;
  }
  process.exit(result.status === null ? 1 : result.status);
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    const cwd = options.cwd || process.cwd();
    const useProcessGroup = process.platform !== 'win32';
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, PWD: cwd },
      stdio: 'inherit',
      // Terminal signals then reach only the proxy, not both processes.
      detached: useProcessGroup,
    });
    const handlers = {};
    let settled = false;
    const childRunning = () => child.pid
      && child.exitCode === null && child.signalCode === null;
    const signalChild = (signal) => {
      if (!childRunning()) return;
      try {
        if (useProcessGroup) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    };
    const killChild = () => signalChild('SIGKILL');
    const removeListeners = () => {
      FORWARDED_SIGNALS.forEach((signal) => {
        process.removeListener(signal, handlers[signal]);
      });
      process.removeListener('exit', killChild);
    };
    const forward = (signal) => signalChild(signal);
    FORWARDED_SIGNALS.forEach((signal) => {
      handlers[signal] = () => forward(signal);
      process.on(signal, handlers[signal]);
    });
    process.once('exit', killChild);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      removeListeners();
      resolve(result);
    };
    child.once('error', (error) => {
      killChild();
      finish({ error });
    });
    child.once('close', (status, signal) => finish({ status, signal }));
  });
}

async function execute(args, commandName) {
  if (!args.length) fail(`missing command; use 'ssdev ${commandName} -- <command>'`);
  let separator = 0;
  if (args[0] === 'host') {
    if (args[1] !== '--') {
      fail(`expected '--' immediately after the host alias; use 'ssdev ${commandName} host -- <command>'`);
    }
    separator = 1;
  } else if (args[0] !== '--') {
    fail(`the service '${args[0]}' is not available inside an ssdev agent container; use 'ssdev ${commandName} -- <command>' for local execution`);
  }
  const commandArgs = args.slice(separator + 1);
  if (!commandArgs.length) fail(`missing command; use 'ssdev ${commandName} -- <command>'`);
  const result = await runProcess(commandArgs[0], commandArgs.slice(1), {
    cwd: applicationDirectory(),
  });
  propagateResult(result, commandArgs[0]);
}

async function updateModuleDeps(args) {
  if (args.length) fail('update-module-deps does not accept arguments');
  if (validateMode() !== 'module') {
    fail('update-module-deps is only available in module mode; project mode has no module dependencies to update');
  }
  if (process.env.SSDEV_MODULE_MODE !== '1') {
    fail('update-module-deps requires SSDEV_MODULE_MODE=1 in a module-mode agent container');
  }
  const result = await runProcess(LOCAL_UPDATER, [], { cwd: process.cwd() });
  propagateResult(result, LOCAL_UPDATER);
}

function printUrl(args) {
  if (args.length) fail('url does not accept arguments');
  validateMode();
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
  fail(`The command 'ssdev ${command}' is not available inside an ssdev agent container.\n\nSupported commands are run, exec, update-module-deps, url, --help, and help.`);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    fs.writeSync(2, `ssdev: missing command\n\n${HELP}`);
    process.exit(1);
  }
  const [command, ...rest] = args;
  if (['--help', '-h', 'help'].includes(command)) {
    if (rest.length) fail('help does not accept arguments');
    validateMode();
    process.stdout.write(HELP);
    return;
  }
  if (command === 'run' || command === 'exec') {
    await execute(rest, command);
    return;
  }
  if (command === 'update-module-deps') {
    await updateModuleDeps(rest);
    return;
  }
  if (command === 'url') {
    printUrl(rest);
    return;
  }
  unsupported(command);
}

main().catch((error) => {
  fail(error.message || String(error));
});
