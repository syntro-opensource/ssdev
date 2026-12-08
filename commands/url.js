const { requireInstance, bindings, webUrl } = require('../docker/instance');

module.exports = async (args) => {
  const instance = await requireInstance(args);
  console.log(webUrl(await bindings(instance, 'host'))); // eslint-disable-line no-console
};
