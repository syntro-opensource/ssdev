const { execFile } = require('child_process');

const DEFAULT_TIMEOUT = 10000;

function timeoutError(timeout) {
  const error = new Error(`Docker command timed out after ${timeout} ms`);
  error.code = 'ETIMEDOUT';
  error.killed = true;
  return error;
}

// Keep the callback shape used by the existing Docker helpers and test doubles.
function docker(args, options = {}) {
  const timeout = options.timeout === undefined ? DEFAULT_TIMEOUT : options.timeout;
  const remaining = options.deadline === undefined
    ? timeout : Math.max(1, options.deadline - Date.now());
  const limit = Math.min(timeout, remaining);

  return new Promise((resolve, reject) => {
    let child;
    let timer;
    let settled = false;
    const finish = (error, stdout = '', stderr = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const result = stdout && typeof stdout === 'object' ? stdout : { stdout, stderr };
      if (error) {
        reject(Object.assign(error, {
          stdout: error.stdout || result.stdout || '',
          stderr: error.stderr || result.stderr || stderr,
        }));
      } else resolve((result.stdout || '').trim());
    };

    try {
      child = execFile('docker', args, finish);
    } catch (error) {
      finish(error);
      return;
    }
    if (settled || !child || typeof child.kill !== 'function') return;
    timer = setTimeout(() => {
      const error = timeoutError(limit);
      child.kill();
      finish(error);
    }, limit);
  });
}

module.exports = docker;
