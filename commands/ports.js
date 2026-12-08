const { requireInstance, bindings, formatAddress } = require('../docker/instance');

module.exports = async (args) => {
  const instance = await requireInstance(args);
  const host = await bindings(instance, 'host');
  const database = await bindings(instance, 'database');
  const describe = (address) => `${formatAddress(address)} -> ${address.target}/${address.protocol}`;
  console.log(`host: ${host.map(describe).join(', ')}\ndatabase: ${database.map(describe).join(', ')}`); // eslint-disable-line no-console
};
