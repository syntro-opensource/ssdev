/* eslint-env jest */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PROVISIONING_PROBE } = require('./readiness');

const phpAvailable = spawnSync('php', ['-v'], { stdio: 'ignore' }).status === 0;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-readiness-php-'));
  fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
  [
    '.ssdev-initialized',
    '.ssdev-base-composer.json',
    'composer.json',
    'vendor/autoload.php',
  ].forEach((file) => fs.writeFileSync(path.join(root, file), '{}\n'));
  const lock = path.join(root, '.ssdev-provision.lock');
  fs.writeFileSync(lock, 'lock\n');
  return { root, lock };
}

function probe(root) {
  const script = PROVISIONING_PROBE.replace('/var/www/html', root);
  return spawnSync('php', ['-r', script], { encoding: 'utf8' });
}

function waitForLock(holder) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('PHP lock holder did not start')), 2000);
    holder.stdout.once('data', () => {
      clearTimeout(timer);
      resolve();
    });
    holder.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function stopHolder(holder) {
  if (holder.exitCode !== null || holder.signalCode !== null) return;
  const exited = new Promise((resolve) => {
    holder.once('exit', resolve);
  });
  holder.kill();
  await exited;
}

(phpAvailable ? test : test.skip)('checks provisioning under a shared non-blocking lock', async () => {
  const { root, lock } = fixture();
  const holder = spawn('php', [
    '-r',
    '$lock = fopen($argv[1], "r+"); if (!flock($lock, LOCK_EX)) { exit(2); }'
      + ' echo "locked\\n"; sleep(10);',
    lock,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  try {
    await waitForLock(holder);
    const during = probe(root);
    expect(during.status).toBe(1);
    expect(during.stdout.trim()).toBe('pending');
  } finally {
    await stopHolder(holder);
  }

  const after = probe(root);
  expect(after.status).toBe(0);
  expect(after.stdout.trim()).toBe('ready');
  fs.rmSync(root, { recursive: true, force: true });
});

(phpAvailable ? test : test.skip)('reports a missing base manifest without changing the volume', () => {
  const { root, lock } = fixture();
  const base = path.join(root, '.ssdev-base-composer.json');
  fs.unlinkSync(base);
  const before = fs.readdirSync(root).sort();

  try {
    const result = probe(root);
    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe('incomplete');
    expect(fs.readdirSync(root).sort()).toEqual(before);
    expect(fs.readFileSync(lock, 'utf8')).toBe('lock\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

(phpAvailable ? test : test.skip)('never creates the provisioning lock during inspection', () => {
  const { root, lock } = fixture();
  fs.unlinkSync(lock);

  try {
    const result = probe(root);
    expect(result.status).toBe(0);
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
