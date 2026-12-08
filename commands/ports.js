const { requireInstance, bindings, formatAddress } = require('../docker/instance');

module.exports = async () => {
  const instance = await requireInstance();
  const host = await bindings(instance, 'host', 80);
  const database = await bindings(instance, 'database', 3306);
  console.log(`host: ${host.map(formatAddress).join(', ')}\ndatabase: ${database.map(formatAddress).join(', ')}`); // eslint-disable-line no-console
};
