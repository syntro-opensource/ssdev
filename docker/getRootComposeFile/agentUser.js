const os = require('os');

function agentUser() {
  if (os.platform() !== 'linux' || typeof process.getuid !== 'function' || typeof process.getgid !== 'function') {
    return {};
  }
  const uid = process.getuid();
  const gid = process.getgid();
  if (uid === 0) {
    throw new Error('Coding agents require a non-root Linux host user so bind-mounted repositories remain writable.');
  }
  return {
    user: `${uid}:${gid}`,
    environment: { HOME: '/tmp' },
  };
}

module.exports = agentUser;
