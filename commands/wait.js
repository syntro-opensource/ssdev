const { waitForEnvironment } = require('../docker/readiness');

module.exports = async (args) => waitForEnvironment(args);
