/* eslint-disable */
const hostVolumes = require('./hostVolumes')
const os = require('os');
const process = require('process');

jest.mock('os');

// jest.mock('process');
// process.getuid.mockReturnValue(600);

const args = {};

test('contains a default volumes definition', () => {
  expect('volumes' in hostVolumes(args)).toBeTruthy();
  const volumes = hostVolumes(args).volumes;
  expect(volumes).toContainEqual('${PWD}:/var/www/html');
});

test('module mode mounts the module and persistent Silverstripe instance', () => {
  os.platform.mockReturnValue('darwin');
  const moduleVolumes = hostVolumes({ mode: 'module' });
  // Source is bind-mounted separately from the persistent generated application.
  expect(moduleVolumes.working_dir).toBe('/var/www/html');
  expect(moduleVolumes.volumes).toContainEqual({
    type: 'bind',
    source: process.cwd(),
    target: '/workspace/module',
  });
  expect(moduleVolumes.volumes).toContainEqual({
    type: 'volume',
    source: 'module_data',
    target: '/var/www/html',
  });
});

test('module-app does not change mounts on any supported platform', () => {
  // The development app is linked within the instance rather than mounted separately.
  ['darwin', 'win32', 'linux'].forEach((platform) => {
    os.platform.mockReturnValue(platform);
    expect(hostVolumes({ mode: 'module', 'module-app': 'development/app' }))
      .toEqual(hostVolumes({ mode: 'module' }));
    expect(hostVolumes({ mode: 'project', 'module-app': 'development/app' }))
      .toEqual(hostVolumes({ mode: 'project' }));
  });
});

test('contains pwd on linux', () => {
  os.platform.mockReturnValue('linux');
  const volumes = hostVolumes(args).volumes;
  expect(volumes).toContain('/etc/passwd:/etc/passwd:ro');
});

test('does not contain pwd on windows or macOS', () => {
  os.platform.mockReturnValue('win32');
  var volumes = hostVolumes(args).volumes;
  expect(volumes).not.toContain('/etc/passwd:/etc/passwd:ro');

  os.platform.mockReturnValue('darwin');
  volumes = hostVolumes(args).volumes;
  expect(volumes).not.toContain('/etc/passwd:/etc/passwd:ro');

  os.platform.mockReturnValue('linux');
  expect(hostVolumes({ mode: 'module' }).volumes).toContain('/etc/passwd:/etc/passwd:ro');
});
