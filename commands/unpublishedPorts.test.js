/* eslint-env jest */
jest.mock('docker-compose', () => ({ upOne: jest.fn() }));
jest.mock('../docker/withComposeConfig', () => jest.fn());
jest.mock('../docker/withInstanceLock', () => jest.fn());
jest.mock('./moduleProvisioning', () => jest.fn());
jest.mock('../docker/instance', () => ({
  requireInstance: jest.fn(),
  bindings: jest.fn(),
  webUrl: jest.fn(),
  formatAddress: jest.fn(({ host, port }) => `${host}:${port}`),
}));

const compose = require('docker-compose');
const withComposeConfig = require('../docker/withComposeConfig');
const withInstanceLock = require('../docker/withInstanceLock');
const provisionModule = require('./moduleProvisioning');
const { requireInstance, bindings, webUrl } = require('../docker/instance');
const serve = require('./serve');
const ports = require('./ports');

let log;

beforeEach(() => {
  jest.clearAllMocks();
  log = jest.spyOn(console, 'log').mockImplementation(() => {});
  requireInstance.mockResolvedValue({ project: 'example' });
});

afterEach(() => jest.restoreAllMocks());

test('ports displays unpublished database without hiding published web bindings', async () => {
  bindings.mockResolvedValueOnce([{
    host: '0.0.0.0', port: '8080', target: 80, protocol: 'tcp',
  }])
    .mockResolvedValueOnce([]);
  await ports({});
  expect(log).toHaveBeenCalledWith('host: 0.0.0.0:8080 -> 80/tcp\ndatabase: not published');
});

test('up succeeds when the host only publishes a UDP port', async () => {
  withInstanceLock.mockImplementation((callback) => callback());
  withComposeConfig.mockImplementation((args, callback) => callback({}));
  provisionModule.mockResolvedValue();
  compose.upOne.mockResolvedValue('started');
  bindings.mockResolvedValue([{
    host: '127.0.0.1', port: '9000', target: 9000, protocol: 'udp',
  }]);
  await expect(serve({})).resolves.toBe('started');
  expect(log).toHaveBeenCalledWith('Web service has no published TCP port; no direct URL is available.');
  expect(webUrl).not.toHaveBeenCalled();
});
