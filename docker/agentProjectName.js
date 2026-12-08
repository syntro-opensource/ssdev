const crypto = require('crypto');
const fs = require('fs');

module.exports = (directory) => {
  const resolvedDirectory = fs.realpathSync(directory);
  const hash = crypto.createHash('sha256').update(resolvedDirectory).digest('hex').slice(0, 20);
  return `ssdev-agent-${hash}`;
};
