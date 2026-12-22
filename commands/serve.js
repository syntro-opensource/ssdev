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
  return withInstanceLock(() => withComposeConfig(
    { ...args, starting: true },
    async (config, effectiveArgs = args) => {
      await provisionModule(effectiveArgs, config, 'ensure');
      const result = await compose.upOne('host', config);
      const instance = await requireInstance(args);
      const addresses = await bindings(instance, 'host');
      const hasWebPort = addresses.some(({ protocol }) => protocol === 'tcp');
      const message = hasWebPort
        ? webUrl(addresses)
        : 'Web service has no published TCP port; no direct URL is available.';
      console.log(message); // eslint-disable-line no-console
      return result;
    },
  ));
}
module.exports = serve;
