/* eslint-env jest */
const { spawnSync } = require('child_process');
const path = require('path');

const cli = path.join(__dirname, 'cli.js');

test('shows CLI help', () => {
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('ssdev <command>');
  expect(result.stdout).toContain('ssdev run [container]');
});

test('passes options to the print command', () => {
  const result = spawnSync(process.execPath, [cli, 'print', '--image-host', 'example:latest'], { encoding: 'utf8' });

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('image: example:latest');
});

test('rejects unknown options', () => {
  const result = spawnSync(process.execPath, [cli, 'print', '--unknown-option'], { encoding: 'utf8' });

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('Unknown argument');
});
