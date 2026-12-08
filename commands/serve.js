const { v2: compose } = require('docker-compose');
const withComposeConfig = require('../docker/withComposeConfig');
const provisionModule = require('./moduleProvisioning');

/**
 * serve - serves the current directory
 *
 * @param  {type} args the cli args
 * @return {void}
 */
async function serve(args) {
  return withComposeConfig(args, async (config) => {
    await provisionModule(args, config, 'ensure');
    return compose.upOne('host', config);
  });
}
module.exports = serve;
