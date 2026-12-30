/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  cliOverrides,
  configFromArgs,
  resolveModuleConfig,
} = require('./moduleConfig');

const fixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'php', 'tests', 'fixtures', 'module-config.json'),
  'utf8',
));
const bridge = path.join(__dirname, '..', 'php', 'tests', 'support', 'moduleConfigBridge.php');
const phpAvailable = spawnSync('php', ['-v'], { stdio: 'ignore' }).status === 0;

function writePackage(directory, packageFixture) {
  if (!packageFixture.present) return;
  const contents = packageFixture.json === undefined
    ? packageFixture.raw
    : JSON.stringify(packageFixture.json, null, 2);
  fs.writeFileSync(path.join(directory, 'package.json'), contents);
}

function outcome(run) {
  try {
    return { result: run() };
  } catch (error) {
    return { error: error.message };
  }
}

function phpOutcome(request) {
  const result = spawnSync('php', [bridge], {
    input: JSON.stringify(request),
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  return JSON.parse(result.stdout);
}

function assertOutcome(actual, fixture, packagePath) {
  const expectedError = fixture.errorPrefix || fixture.error;
  if (expectedError) {
    expect(actual.result).toBeUndefined();
    expect(typeof actual.error).toBe('string');
    const expected = expectedError.replace('{packagePath}', packagePath);
    if (fixture.errorPrefix) expect(actual.error.startsWith(expected)).toBe(true);
    else expect(actual.error).toBe(expected);
    return;
  }
  expect(actual.error).toBeUndefined();
  expect(actual.result).toEqual(fixture.expected);
}

function resolveFixture(fixture, operation, directory) {
  const packagePath = path.join(directory, 'package.json');
  const options = {};
  if (fixture.overrides !== undefined) options.overrides = fixture.overrides;
  if (fixture.fallback !== undefined) options.fallback = fixture.fallback;
  const js = outcome(() => resolveModuleConfig(directory, options));
  const php = phpAvailable ? phpOutcome({
    operation,
    moduleRoot: directory,
    options,
  }) : null;
  return { packagePath, js, php };
}

describe('module configuration fixtures', () => {
  test.each(fixtures.resolve.map((fixture) => [fixture.name, fixture]))(
    'resolves %s',
    (name, fixture) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-module-config-js-'));
      try {
        writePackage(directory, fixture.package);
        const { packagePath, js, php } = resolveFixture(fixture, 'resolveModuleConfig', directory);
        assertOutcome(js, fixture, packagePath);
        if (phpAvailable) {
          assertOutcome(php, fixture, packagePath);
          if (fixture.errorPrefix) {
            expect(php.error.startsWith(fixture.errorPrefix.replace('{packagePath}', packagePath)))
              .toBe(true);
          } else if (fixture.error) {
            expect(php.error).toBe(js.error);
          } else {
            expect(php.result).toEqual(js.result);
          }
        }
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  test.each(fixtures.cliOverrides.map((fixture) => [fixture.name, fixture]))(
    'extracts CLI overrides: %s',
    (name, fixture) => {
      const js = outcome(() => cliOverrides(fixture.rawArgs, fixture.options || {}));
      assertOutcome(js, fixture, '');
      if (phpAvailable) {
        const php = phpOutcome({
          operation: 'cliOverrides',
          rawArgs: fixture.rawArgs,
          options: fixture.options || {},
        });
        assertOutcome(php, fixture, '');
        expect(php).toEqual(js);
      }
    },
  );

  test.each(fixtures.configFromArgs.map((fixture) => [fixture.name, fixture]))(
    'builds configuration from args: %s',
    (name, fixture) => {
      const js = outcome(() => configFromArgs(fixture.args));
      assertOutcome(js, fixture, '');
      if (phpAvailable) {
        const php = phpOutcome({
          operation: 'configFromArgs',
          args: fixture.args,
        });
        assertOutcome(php, fixture, '');
        expect(php).toEqual(js);
      }
    },
  );
});
