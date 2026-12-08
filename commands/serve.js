const compose = require('docker-compose');
const withComposeConfig = require('../docker/withComposeConfig');
const provisionModule = require('./moduleProvisioning');
const { requireInstance, bindings, webUrl } = require('../docker/instance');

/**
 * serve - serves the current directory
 *
 * @param  {type} args the cli args
 * @return {void}
 */
async function serve(args) {
  return withComposeConfig({ ...args, starting: true }, async (config) => {
    await provisionModule(args, config, 'ensure');
    const result = await compose.upOne('host', config);
    const instance = await requireInstance();
    console.log(webUrl(await bindings(instance, 'host', 80))); // eslint-disable-line no-console
    return result;
  });
}
module.exports = serve;
