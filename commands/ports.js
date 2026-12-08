const { requireInstance, bindings, formatAddress } = require('../docker/instance');

module.exports = async (args) => {
  const instance = await requireInstance(args);
  const host = await bindings(instance, 'host');
  const database = await bindings(instance, 'database');
  const describe = (addresses) => (addresses.length
    ? addresses.map((address) => `${formatAddress(address)} -> ${address.target}/${address.protocol}`).join(', ')
    : 'not published');
  console.log(`host: ${describe(host)}\ndatabase: ${describe(database)}`); // eslint-disable-line no-console
};
