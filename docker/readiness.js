const http = require('http');
const docker = require('./docker');
const {
  findInstance, bindings, webUrl, resolvedDirectory,
} = require('./instance');

const REQUIRED_SERVICES = ['host', 'database'];
const DEFAULT_CHECK_TIMEOUT = 2000;
const STOPPED_STATES = new Set(['exited', 'dead']);
const ACTIVE_STATES = new Set(['running', 'restarting', 'created', 'paused', 'removing']);
const CHECK_LABELS = {
  containers: 'containers',
  health: 'health checks',
  web: 'webserver',
  database: 'database',
  provisioning: 'module provisioning',
};

function absentStatus(args = {}) {
  return {
    instance: null,
    state: 'absent',
    mode: args.mode === 'module' ? 'module' : 'project',
    agentMode: Boolean(args.agent),
    ready: false,
    url: null,
    failedServices: [],
    checks: {
      containers: 'absent',
      health: 'unknown',
      web: 'unknown',
      database: 'unknown',
      provisioning: 'unknown',
    },
    pending: ['environment'],
  };
}

function pendingChecks(checks) {
  return Object.keys(CHECK_LABELS)
    .filter((name) => !['ready', 'not-applicable'].includes(checks[name]));
}

function makeStatus(instance, state, checks, url, args = {}, failedServicesList = []) {
  const ready = state === 'running' && Object.values(checks)
    .every((value) => ['ready', 'not-applicable'].includes(value));
  const mode = instance.mode || args.mode;
  return {
    instance: instance.project,
    state,
    mode: mode === 'module' ? 'module' : 'project',
    agentMode: Boolean(instance.agent),
    ready,
    url,
    failedServices: failedServicesList,
    checks,
    pending: pendingChecks(checks),
  };
}

function parseRows(output) {
  return output.split('\n').filter((line) => line.trim()).map((line) => line.split('\t'));
}

function parseJsonLines(output) {
  return output.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
}

async function containerRows(instance, directory, options) {
  const output = await docker([
    'ps', '--all',
    '--filter', 'label=com.docker.compose.project.working_dir',
    '--filter', `label=com.docker.compose.project=${instance.project}`,
    '--filter', 'label=com.docker.compose.oneoff=False',
    '--format', '{{.ID}}\t{{.Label "com.docker.compose.service"}}\t{{.State}}\t{{.Label "com.docker.compose.project.working_dir"}}',
  ], options);
  const resolved = resolvedDirectory(directory);
  return parseRows(output).filter(([id, service, , workingDirectory]) => (
    id && REQUIRED_SERVICES.includes(service) && workingDirectory
    && resolvedDirectory(workingDirectory) === resolved
  ));
}

function selectContainers(rows) {
  const selected = {};
  REQUIRED_SERVICES.forEach((service) => {
    const matches = rows.filter(([, name]) => name === service);
    // Prefer an active replacement over an old stopped container.
    selected[service] = matches.find(([, , state]) => state === 'running')
      || matches.find(([, , state]) => ACTIVE_STATES.has(state)) || matches[0];
  });
  return selected;
}

async function inspectStates(containers, options) {
  const ids = REQUIRED_SERVICES.map((service) => containers[service])
    .filter(Boolean).map(([id]) => id);
  if (!ids.length) return {};
  const output = await docker(['inspect', '--format', '{{json .State}}', ...ids], options);
  const states = parseJsonLines(output);
  return Object.fromEntries(ids.map((id, index) => [id, states[index] || {}]));
}

function lifecycleState(containers) {
  const fullyStopped = REQUIRED_SERVICES.every((service) => containers[service]
    && STOPPED_STATES.has(containers[service][2]));
  if (fullyStopped) return 'stopped';
  if (REQUIRED_SERVICES.every((service) => containers[service]
    && containers[service][2] === 'running')) return 'running';
  const failed = REQUIRED_SERVICES.some((service) => containers[service]
    && STOPPED_STATES.has(containers[service][2]));
  return failed ? 'failed' : 'starting';
}

function failedServices(containers) {
  if (lifecycleState(containers) === 'stopped') return [];
  return REQUIRED_SERVICES.filter((service) => containers[service]
    && STOPPED_STATES.has(containers[service][2]));
}

function healthState(containers, states, state) {
  if (state !== 'running') return state === 'stopped' ? 'unknown' : 'pending';
  const statuses = REQUIRED_SERVICES.map((service) => containers[service])
    .filter(Boolean).map(([id]) => states[id] && states[id].Health && states[id].Health.Status)
    .filter(Boolean);
  if (statuses.includes('unhealthy')) return 'unhealthy';
  if (statuses.includes('starting')) return 'pending';
  return 'ready';
}

function targetPort(addresses, fallback, preferred = 80) {
  const tcp = addresses.filter(({ protocol }) => !protocol || protocol === 'tcp');
  if (!tcp.length) return fallback;
  const target = tcp.some((address) => address.target === preferred) ? preferred
    : Math.min(...tcp.map((address) => address.target || fallback));
  return target;
}

async function publishedAddresses(instance, service, container, directory, options) {
  if (!container || container[2] !== 'running') return [];
  try {
    return await bindings(instance, service, directory, options);
  } catch (error) {
    if (error.message.startsWith(`No running ${service} service`)) return [];
    throw error;
  }
}

function probeOptions(options) {
  return {
    timeout: options.timeout === undefined ? DEFAULT_CHECK_TIMEOUT : options.timeout,
    ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
  };
}

function remainingTimeout(options) {
  const timeout = options.timeout === undefined ? DEFAULT_CHECK_TIMEOUT : options.timeout;
  if (options.deadline === undefined) return timeout;
  return Math.max(0, Math.min(timeout, options.deadline - Date.now()));
}

function deadlineExceeded(options) {
  return options.deadline !== undefined && Date.now() >= options.deadline;
}

function probeHttp(url, options) {
  const timeout = remainingTimeout(options);
  if (!timeout) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    let request;
    const done = (reachable, response) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (response) response.destroy();
      if (request) request.destroy();
      resolve(reachable);
    };
    // This timer covers connection setup and headers, not just socket inactivity.
    timer = setTimeout(() => done(false), timeout);
    try {
      request = http.request(url, { method: 'GET', agent: false }, (response) => {
        // Any valid response headers prove reachability; do not consume the body.
        done(true, response);
      });
      request.on('error', () => done(false));
      request.end();
    } catch (error) {
      done(false);
    }
  });
}

function probeResult(output) {
  return (output || '').trim();
}

function probeError(error, result) {
  const diagnostics = (error.stderr || '').trim();
  const originalMessage = error.message || '';
  const message = diagnostics && !originalMessage.includes(diagnostics)
    ? `${originalMessage}\n${diagnostics}` : originalMessage;
  const fallback = `Readiness probe failed${result ? `: ${result}` : '.'}`;
  const finalMessage = !message || message === 'probe failed' ? fallback : message;
  return Object.assign(new Error(finalMessage), {
    code: error.code,
    stdout: error.stdout,
    stderr: error.stderr,
    exitCode: error.exitCode,
  });
}

async function probeDocker(args, options) {
  let output;
  try {
    output = await docker(args, options);
  } catch (error) {
    if (error.code === 'ETIMEDOUT') return 'pending';
    const result = probeResult(error.stdout);
    if (['pending', 'unavailable'].includes(result)) return 'pending';
    throw probeError(error, result);
  }
  const result = probeResult(output);
  if (result === 'ready') return 'ready';
  if (['pending', 'unavailable'].includes(result)) return 'pending';
  throw new Error(`Readiness probe returned an unexpected result${result ? `: ${result}` : '.'}`);
}

function httpProbe(port) {
  return `$socket = @fsockopen("127.0.0.1", ${port}, $errorNumber, $errorMessage, 1);`
    + ' if (!$socket) { echo "unavailable"; exit(1); }'
    + ' @fwrite($socket, "GET / HTTP/1.0\\r\\nHost: localhost\\r\\n\\r\\n");'
    + ' $line = @fgets($socket); fclose($socket);'
    + ' if ($line && strpos($line, "HTTP/") === 0) { echo "ready"; exit(0); }'
    + ' echo "unavailable"; exit(1);';
}

function databaseProbe(port) {
  return `$socket = @fsockopen("database", ${port}, $errorNumber, $errorMessage, 1);`
    + ' if (!$socket) { echo "unavailable"; exit(1); }'
    + ' fclose($socket); echo "ready";';
}

const PROVISIONING_PROBE = '$root = "/var/www/html";'
  + '$lockPath = $root . "/.ssdev-provision.lock"; $lock = null;'
  + 'if (is_file($lockPath)) { $lock = @fopen($lockPath, "r");'
  + ' if ($lock === false) { echo "error"; exit(3); }'
  + ' if (!flock($lock, LOCK_SH | LOCK_NB)) { fclose($lock); echo "pending"; exit(1); } }'
  + '$result = "ready"; $exitCode = 0;'
  + 'try { $required = [".ssdev-initialized", ".ssdev-base-composer.json", "composer.json", "vendor/autoload.php"];'
  + ' $missing = array_values(array_filter($required, function ($file) use ($root) { return !is_file($root . "/" . $file); }));'
  + ' if ($missing) { $result = is_file($root . "/.ssdev-initialized") ? "incomplete" : "pending"; $exitCode = 1; }'
  + '} finally { if (is_resource($lock)) { flock($lock, LOCK_UN); fclose($lock); } }'
  + 'echo $result; exit($exitCode);';

async function provisioningState(container, options) {
  if (!container) return 'pending';
  let output;
  try {
    output = await docker(['exec', container[0], 'php', '-r', PROVISIONING_PROBE], options);
  } catch (error) {
    if (error.code === 'ETIMEDOUT') return 'pending';
    const result = probeResult(error.stdout);
    if (result === 'pending') return 'pending';
    if (result === 'incomplete') return 'incomplete';
    throw probeError(error, result);
  }
  const result = probeResult(output);
  if (['ready', 'pending', 'incomplete'].includes(result)) return result;
  throw new Error(`Module provisioning probe returned an unexpected result${result ? `: ${result}` : '.'}`);
}

async function inspectEnvironment(args = {}, options = {}) {
  const directory = options.directory || process.cwd();
  const dockerOptions = probeOptions(options);
  const instance = await findInstance(directory, args, true, dockerOptions);
  if (!instance) return absentStatus(args);

  const rows = await containerRows(instance, directory, dockerOptions);
  const containers = selectContainers(rows);
  const states = await inspectStates(containers, dockerOptions);
  const state = lifecycleState(containers);
  const failedServicesList = failedServices(containers);
  const mode = (instance.mode || args.mode) === 'module' ? 'module' : 'project';
  const { host, database } = containers;
  const hostRunning = Boolean(host && host[2] === 'running');
  const databaseRunning = Boolean(database && database[2] === 'running');
  let containerCheck = 'pending';
  if (state === 'running') containerCheck = 'ready';
  else if (state === 'stopped') containerCheck = 'stopped';
  else if (state === 'failed') containerCheck = 'failed';
  let provisioningCheck = 'not-applicable';
  if (mode === 'module') provisioningCheck = hostRunning ? 'pending' : 'unknown';
  const checks = {
    containers: containerCheck,
    health: healthState(containers, states, state),
    web: hostRunning ? 'pending' : 'unknown',
    database: databaseRunning ? 'pending' : 'unknown',
    provisioning: provisioningCheck,
  };

  let url = null;
  let hostAddresses = [];
  let databaseAddresses = [];
  if (hostRunning) {
    hostAddresses = await publishedAddresses(instance, 'host', host, directory, dockerOptions);
    try {
      url = webUrl(hostAddresses);
    } catch (error) {
      if (error.message !== 'No published TCP port found for the host service.') throw error;
    }
    if (state === 'failed') return makeStatus(instance, state, checks, url, args, failedServicesList);
    if (checks.health === 'unhealthy') {
      return makeStatus(instance, state, checks, url, args, failedServicesList);
    }
    if (url) {
      const reachable = await probeHttp(url, dockerOptions);
      checks.web = reachable ? 'ready' : 'unavailable';
    } else {
      checks.web = await probeDocker([
        'exec', host[0], 'php', '-r', httpProbe(targetPort(hostAddresses, 80)),
      ], dockerOptions);
    }
    if (deadlineExceeded(dockerOptions)) {
      checks.web = 'pending';
      return makeStatus(instance, state, checks, url, args, failedServicesList);
    }
    if (databaseRunning) {
      databaseAddresses = await publishedAddresses(instance, 'database', database, directory, dockerOptions);
      checks.database = await probeDocker([
        'exec', host[0], 'php', '-r', databaseProbe(targetPort(databaseAddresses, 3306, 3306)),
      ], dockerOptions);
      if (deadlineExceeded(dockerOptions)) {
        checks.database = 'pending';
        return makeStatus(instance, state, checks, url, args, failedServicesList);
      }
    }
    if (mode === 'module') {
      if (deadlineExceeded(dockerOptions)) {
        return makeStatus(instance, state, checks, url, args, failedServicesList);
      }
      checks.provisioning = await provisioningState(host, dockerOptions);
      if (deadlineExceeded(dockerOptions)) checks.provisioning = 'pending';
    }
  }

  return makeStatus(instance, state, checks, url, args, failedServicesList);
}

function terminalError(status) {
  let error = null;
  if (status.state === 'absent') {
    error = new Error('No ssdev environment found in this directory. Run ssdev up first.');
  } else if (status.state === 'stopped') {
    error = new Error('The ssdev environment is stopped. Run ssdev up before waiting for readiness.');
  } else if (status.failedServices && status.failedServices.length) {
    const label = status.failedServices.length === 1 ? 'service' : 'services';
    error = new Error(`Required ${label} failed: ${status.failedServices.join(', ')}.`);
  } else if (status.checks.health === 'unhealthy') {
    error = new Error('The ssdev environment has unhealthy service containers.');
  } else if (status.checks.provisioning === 'incomplete') {
    error = new Error('Module provisioning is incomplete; inspect the host container logs before retrying.');
  }
  if (error) error.exitCode = 1;
  return error;
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function validateTimeout(value) {
  const invalidType = value === null || typeof value === 'boolean' || typeof value === 'object'
    || (typeof value === 'string' && !value.trim());
  const timeout = Number(value);
  if (invalidType || !Number.isFinite(timeout) || timeout < 0) {
    throw new Error('The wait timeout must be a non-negative number of seconds.');
  }
  return timeout;
}

function timeoutError(timeout, status) {
  const pending = status && status.pending
    ? status.pending.map((name) => CHECK_LABELS[name] || name).join(', ') : 'environment';
  const error = new Error(`Timed out after ${timeout} seconds; waiting for ${pending}.`);
  error.exitCode = 2;
  return error;
}

async function waitForEnvironment(args = {}, dependencies = {}) {
  const inspect = dependencies.inspectEnvironment || inspectEnvironment;
  const sleep = dependencies.delay || delay;
  const pollInterval = dependencies.pollInterval === undefined ? 1000 : dependencies.pollInterval;
  const timeout = validateTimeout(args.timeout === undefined ? 120 : args.timeout);
  if (timeout === 0) {
    const status = await inspect(args, { timeout: DEFAULT_CHECK_TIMEOUT });
    if (status.ready) return status;
    const terminal = terminalError(status);
    if (terminal) throw terminal;
    throw timeoutError(0, status);
  }
  const deadline = Date.now() + timeout * 1000;
  let lastStatus;

  // Polls are deliberately sequential so every check shares the same deadline.
  /* eslint-disable no-constant-condition, no-await-in-loop, no-continue */
  while (true) {
    const remaining = Math.max(1, deadline - Date.now());
    try {
      lastStatus = await inspect(args, {
        deadline,
        timeout: Math.min(DEFAULT_CHECK_TIMEOUT, remaining),
      });
    } catch (error) {
      if (error.code !== 'ETIMEDOUT') throw error;
      if (Date.now() < deadline) {
        await sleep(Math.min(pollInterval, Math.max(1, deadline - Date.now())));
        continue;
      }
    }
    if (lastStatus && lastStatus.ready) return lastStatus;
    const terminal = lastStatus && terminalError(lastStatus);
    if (terminal) throw terminal;
    if (Date.now() >= deadline) break;
    await sleep(Math.min(pollInterval, Math.max(1, deadline - Date.now())));
  }
  /* eslint-enable no-constant-condition, no-await-in-loop, no-continue */

  throw timeoutError(timeout, lastStatus);
}

module.exports = {
  inspectEnvironment,
  waitForEnvironment,
  validateTimeout,
  terminalError,
  // Exported for focused tests of the probe and lifecycle rules.
  lifecycleState,
  failedServices,
  selectContainers,
  healthState,
  probeHttp,
  remainingTimeout,
  httpProbe,
  databaseProbe,
  PROVISIONING_PROBE,
};
