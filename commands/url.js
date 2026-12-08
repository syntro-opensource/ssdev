const { requireInstance, bindings, webUrl } = require('../docker/instance');

module.exports = async () => {
  const instance = await requireInstance();
  console.log(webUrl(await bindings(instance, 'host', 80))); // eslint-disable-line no-console
};
