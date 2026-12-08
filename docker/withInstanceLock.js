const os = require('os');
const path = require('path');
const lockfile = require('proper-lockfile');
const agentProjectName = require('./agentProjectName');

module.exports = async (callback) => {
  const lockPath = path.join(os.tmpdir(), `${agentProjectName(process.cwd())}.lock`);
  const release = await lockfile.lock(process.cwd(), {
    lockfilePath: lockPath,
    stale: 30000,
    retries: {
      retries: 600, factor: 1, minTimeout: 1000, maxTimeout: 1000,
    },
  });
  try {
    return await callback();
  } finally {
    await release();
  }
};
