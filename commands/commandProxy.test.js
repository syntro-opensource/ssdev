/* eslint-env jest */
jest.mock('../docker/withComposeConfig', () => jest.fn());
jest.mock('../docker/execComposeWithTTY', () => jest.fn());
jest.mock('./moduleProvisioning', () => jest.fn());

const withComposeConfig = require('../docker/withComposeConfig');
const execComposeWithTTY = require('../docker/execComposeWithTTY');
const provisionModule = require('./moduleProvisioning');
const run = require('./run');
const exec = require('./exec');

const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

beforeEach(() => {
  jest.clearAllMocks();
  withComposeConfig.mockImplementation((args, callback) => (
    callback({ config: [], commandOptions: [] })
  ));
  execComposeWithTTY.mockResolvedValue({ exitCode: 0, signal: null });
  provisionModule.mockResolvedValue();
});

afterEach(() => {
  if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
  else delete process.stdin.isTTY;
  if (stdoutDescriptor) Object.defineProperty(process.stdout, 'isTTY', stdoutDescriptor);
  else delete process.stdout.isTTY;
});

['run', 'exec'].forEach((name) => {
  [true, false].forEach((pipedInput) => {
    test(`${name} ${pipedInput ? 'disables' : 'retains'} TTY with terminal output`, async () => {
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: !pipedInput });
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      const command = name === 'run' ? run : exec;

      await command({ container: 'host', '--': ['example'] });

      const options = execComposeWithTTY.mock.calls[0][2];
      expect(options.commandOptions.includes('-T')).toBe(pipedInput);
      expect(options.returnStatus).toBe(true);
      if (name === 'run') {
        expect(provisionModule.mock.calls[0][1].ignoreStdin).toBe(pipedInput ? true : undefined);
      }
    });
  });
});
