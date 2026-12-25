const { inspectEnvironment } = require('../docker/readiness');

function formatStatus(status) {
  if (status.state === 'absent') return 'No ssdev environment found. State: absent; ready: no.';
  const lines = [
    `Instance: ${status.instance}`,
    `State: ${status.state}`,
    `Mode: ${status.mode}`,
    `Agent mode: ${status.agentMode ? 'yes' : 'no'}`,
    `Ready: ${status.ready ? 'yes' : 'no'}`,
    `URL: ${status.url || 'not published'}`,
    `Checks: ${Object.entries(status.checks).map(([name, value]) => `${name}=${value}`).join(', ')}`,
  ];
  if (status.failedServices.length) lines.push(`Failed services: ${status.failedServices.join(', ')}`);
  if (status.pending.length) lines.push(`Waiting for: ${status.pending.join(', ')}`);
  return lines.join('\n');
}

module.exports = async (args) => {
  const status = await inspectEnvironment(args);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(status)}\n`);
  } else {
    console.log(formatStatus(status)); // eslint-disable-line no-console
  }
  return status;
};

module.exports.formatStatus = formatStatus;
