/* eslint-env jest */
const { EventEmitter } = require('events');
const childProcess = require('child_process');

jest.mock('child_process', () => ({ spawn: jest.fn() }));

const execComposeWithTTY = require('./index');

let child;
beforeEach(() => {
  child = new EventEmitter();
  childProcess.spawn.mockReset();
  childProcess.spawn.mockReturnValue(child);
});

test('returns a proxied process status and inherits standard streams', async () => {
  const result = execComposeWithTTY('run', ['host', 'false'], {
    config: ['compose.yml'], commandOptions: ['--rm'], returnStatus: true,
  });
  child.emit('exit', 17, null);

  await expect(result).resolves.toEqual({ exitCode: 17, signal: null });
  expect(childProcess.spawn).toHaveBeenCalledWith('docker', [
    'compose', '-f', 'compose.yml', 'run', '--rm', 'host', 'false',
  ], expect.objectContaining({ stdio: 'inherit' }));
});

test('preserves signal termination in proxied status', async () => {
  const result = execComposeWithTTY('exec', ['host', 'example'], { config: [], returnStatus: true });
  child.emit('exit', null, 'SIGTERM');
  await expect(result).resolves.toEqual({ exitCode: null, signal: 'SIGTERM' });
});

test('still rejects a spawn error when proxying', async () => {
  const result = execComposeWithTTY('run', ['host', 'example'], { config: [], returnStatus: true });
  const error = new Error('spawn failed');
  child.emit('error', error);
  await expect(result).rejects.toBe(error);
});

test('can isolate provisioning from the command input stream', async () => {
  const result = execComposeWithTTY('run', ['host', 'example'], { config: [], ignoreStdin: true });
  child.emit('exit', 0, null);
  await expect(result).resolves.toBe(0);
  expect(childProcess.spawn).toHaveBeenCalledWith('docker', expect.any(Array), expect.objectContaining({
    stdio: ['ignore', 'inherit', 'inherit'],
  }));
});

test('still rejects nonzero exit codes for internal commands', async () => {
  const result = execComposeWithTTY('run', ['host', 'example'], { config: [] });
  child.emit('exit', 17, null);
  await expect(result).rejects.toMatchObject({
    message: 'Docker Compose run failed with exit code 17', exitCode: 17,
  });
});

test('reports signals for internal commands', async () => {
  const result = execComposeWithTTY('run', ['host', 'example'], { config: [] });
  child.emit('exit', null, 'SIGTERM');
  await expect(result).rejects.toMatchObject({
    message: 'Docker Compose run failed with signal SIGTERM', signal: 'SIGTERM',
  });
});
