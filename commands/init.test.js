/* eslint-env jest */
jest.mock('child_process', () => ({ execSync: jest.fn() }));

const { execSync } = require('child_process');
const os = require('os');
const init = require('./init');

describe('project initialization image selection', () => {
  beforeEach(() => {
    execSync.mockReset();
    jest.spyOn(os, 'platform').mockReturnValue('darwin');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('uses the effective host image when container is not explicit', () => {
    init({
      'image-host': 'example/host',
      'host-version': '8.3-apache',
      recipe: 'example/recipe:^1',
      path: 'example-project',
    });

    expect(execSync).toHaveBeenCalledTimes(1);
    expect(execSync.mock.calls[0][0]).toContain('example/host:8.3-apache composer create-project');
  });

  test('preserves an explicitly configured container', () => {
    init({
      container: 'custom/container:custom-tag',
      recipe: 'example/recipe:^1',
      path: 'example-project',
    });

    expect(execSync.mock.calls[0][0]).toContain('custom/container:custom-tag composer create-project');
  });
});
