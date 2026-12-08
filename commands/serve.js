const compose = require('docker-compose');
const withComposeConfig = require('../docker/withComposeConfig');
const provisionModule = require('./moduleProvisioning');
const { requireInstance, bindings, webUrl } = require('../docker/instance');
const withInstanceLock = require('../docker/withInstanceLock');

/**
 * serve - serves the current directory
 *
 * @param  {type} args the cli args
 * @return {void}
 */
async function serve(args) {
  return withInstanceLock(() => withComposeConfig({ ...args, starting: true }, async (config) => {
    await provisionModule(args, config, 'ensure');
    const result = await compose.upOne('host', config);
    const instance = await requireInstance(args);
    console.log(webUrl(await bindings(instance, 'host'))); // eslint-disable-line no-console
    return result;
  }));
}
module.exports = serve;
