/* eslint-env node */

function splitImageReference(reference) {
  const slash = reference.lastIndexOf('/');
  const colon = reference.lastIndexOf(':');
  if (colon <= slash) {
    throw new Error(`Integration image must include a Docker tag: ${reference}`);
  }
  return {
    repository: reference.slice(0, colon),
    version: reference.slice(colon + 1),
  };
}

const hostImage = process.env.SSDEV_TEST_HOST_IMAGE || 'ghcr.io/syntro-opensource/ssdev-host:8.4-apache';
const piImage = process.env.SSDEV_TEST_AGENT_IMAGE || 'ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache';
const copilotImage = process.env.SSDEV_TEST_COPILOT_IMAGE || 'ghcr.io/syntro-opensource/ssdev-agent-copilot:8.4-apache';
const opencodeImage = process.env.SSDEV_TEST_OPENCODE_IMAGE || 'ghcr.io/syntro-opensource/ssdev-agent-opencode:8.4-apache';
const host = splitImageReference(hostImage);
const pi = splitImageReference(piImage);
const copilot = splitImageReference(copilotImage);
const opencode = splitImageReference(opencodeImage);
const imageArgs = [
  '--image-host', host.repository,
  '--host-version', host.version,
  '--pi-image', pi.repository,
  '--pi-version', pi.version,
  '--copilot-image', copilot.repository,
  '--copilot-version', copilot.version,
  '--opencode-image', opencode.repository,
  '--opencode-version', opencode.version,
];

module.exports = {
  hostImage,
  agentBaseImage: process.env.SSDEV_TEST_AGENT_BASE_IMAGE || 'ghcr.io/syntro-opensource/ssdev-agent-base:8.4-apache',
  imageArgs,
};
