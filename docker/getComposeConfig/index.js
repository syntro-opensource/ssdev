const fs = require('fs');
const path = require('path');
const process = require('process');

/**
 * getComposeConfig - returns a config for the docker-compose call
 * by the 'docker-compose' module.
 *
 * @param  {Object} args            the args from the CLI
 * @param  {Object} rootComposeFile the file
 * @return {Object}                 description
 */
function getComposeConfig(args, rootComposeFile) {
  const directory = fs.realpathSync(process.cwd());
  const options = {
    cwd: directory,
    log: true,
    config: [
      rootComposeFile.name,
    ],
    composeOptions: [
      ['--project-directory', directory],
    ],
    commandOptions: [],
  };
  if (fs.existsSync(path.join(directory, 'docker-compose.yml'))) {
    options.config.push(path.join(directory, 'docker-compose.yml'));
  }
  return options;
}

module.exports = getComposeConfig;
