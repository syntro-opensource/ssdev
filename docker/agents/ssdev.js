#!/usr/bin/env node
const fs = require('fs');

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

run and exec replace this process with the requested executable in the
current agent container, using SSDEV_APP_DIR as the working directory.
The optional host argument is an alias and does not start or
access another container. No Docker, Docker Compose, or Docker socket access
is required. The executed command inherits the current terminal, standard
streams, environment, and native signal handling. PWD is the effective
SSDEV_APP_DIR.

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

function main() {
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
  if (command === 'url') {
    printUrl(rest);
    return;
  }
  unsupported(command);
}

main();
