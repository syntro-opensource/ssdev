/* eslint-env jest */
const { contextEnv, renderAgentContext } = require('./agentContext');

const moduleEnv = {
  SSDEV_MODE: 'module',
  SSDEV_PROJECT_DIR: '/workspace/module',
  SSDEV_APP_DIR: '/var/www/html',
  SSDEV_VENDOR_DIR: '/var/www/html/vendor',
  SSDEV_BIN_DIR: '/var/www/html/vendor/bin',
  SSDEV_APP_URL: 'http://host',
};

const projectEnv = { ...moduleEnv, SSDEV_MODE: 'project', SSDEV_PROJECT_DIR: '/var/www/html' };

test('project context describes the shared checkout', () => {
  const text = renderAgentContext(contextEnv(projectEnv));

  expect(text).toContain('SSDEV_MODE=project');
  expect(text).toContain('SSDEV_PROJECT_DIR=/var/www/html');
  expect(text).toContain('Work in "/var/www/html". This checkout is the Silverstripe application.');
  expect(text).toContain('ssdev exec -- composer show');
  expect(text).toContain('playwright screenshot --browser chromium "$SSDEV_APP_URL" /tmp/application.png');
  expect(text).toContain('Docker and Docker Compose are unavailable inside this container.');
  expect(text).toContain('Respect existing project instructions');
  expect(text).not.toContain('update-module-deps');
  expect(text).not.toContain('## Source Code');
});

test('module context separates module checkout and generated application', () => {
  const text = renderAgentContext(contextEnv(moduleEnv));

  expect(text).toContain('SSDEV_MODE=module');
  expect(text).toContain('SSDEV_PROJECT_DIR=/workspace/module');
  expect(text).toContain('The current repository contains a Silverstripe module.');
  expect(text).toContain('Make module source code changes within "$SSDEV_PROJECT_DIR".');
  expect(text).toContain('Avoid modifying generated application files');
  expect(text).toContain('- ssdev exec -- vendor/bin/phpunit "$SSDEV_PROJECT_DIR/tests"');
  expect(text).toContain('ssdev.module-deps in the module\'s package.json');
  expect(text).toContain('ssdev update-module-deps');
  expect(text).toContain('Respect existing module instructions');
  expect(text).not.toContain('This checkout is the Silverstripe application.');
});

test('every mode lists the six effective runtime values and the PATH precedence', () => {
  [moduleEnv, projectEnv].forEach((env) => {
    const text = renderAgentContext(contextEnv(env));

    Object.values({
      SSDEV_MODE: env.SSDEV_MODE,
      SSDEV_PROJECT_DIR: env.SSDEV_PROJECT_DIR,
      SSDEV_APP_DIR: env.SSDEV_APP_DIR,
      SSDEV_VENDOR_DIR: env.SSDEV_VENDOR_DIR,
      SSDEV_BIN_DIR: env.SSDEV_BIN_DIR,
      SSDEV_APP_URL: env.SSDEV_APP_URL,
    }).forEach((value) => expect(text).toContain(value));
    expect(text).toContain('PATH searches system');
    expect(text).toContain('then "$SSDEV_BIN_DIR"');
    expect(text).toContain('Run ssdev url to print the effective application URL.');
    expect(text).toContain('localhost refers to the agent container');
    expect(text).toContain('Do not create or switch to additional Git worktrees.');
    expect(text).toContain('require separate ssdev instances');
  });
});

test('renders only the six runtime variables, never other environment values', () => {
  const text = renderAgentContext(contextEnv({
    ...moduleEnv,
    SS_DATABASE_PASSWORD: 'dbsecret',
    GH_TOKEN: 'tokensecret',
    ANTHROPIC_API_KEY: 'keysecret',
  }));

  expect(text).not.toContain('dbsecret');
  expect(text).not.toContain('tokensecret');
  expect(text).not.toContain('keysecret');
});

test('missing or invalid runtime variables fail instead of rendering partial context', () => {
  expect(() => contextEnv({ ...moduleEnv, SSDEV_MODE: 'docker' }))
    .toThrow(/SSDEV_MODE/);
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: '  ' }))
    .toThrow(/SSDEV_APP_URL/);
  expect(() => contextEnv({ ...projectEnv, SSDEV_BIN_DIR: undefined }))
    .toThrow(/SSDEV_BIN_DIR/);
});

test('SSDEV_APP_URL must not carry credentials or sensitive parameters', () => {
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://admin:s3cret@host' }))
    .toThrow(/must not embed credentials/);
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://host/?access_token=abc' }))
    .toThrow(/sensitive parameter/);
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://host/?authorization=Bearer%20abc' }))
    .toThrow(/sensitive parameter/);
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://host/?key=abc' }))
    .toThrow(/sensitive parameter/);
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://host/#access_token=s3cret' }))
    .toThrow(/sensitive parameter/);
  expect(contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://host/#main' }).appUrl)
    .toBe('http://host/#main');
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'ftp://host' }))
    .toThrow(/HTTP\(S\)/);
  expect(() => contextEnv({ ...moduleEnv, SSDEV_APP_URL: 'http://host:8080/sub?debug=1' }))
    .not.toThrow();
});

test('URL validation errors never echo the raw value', () => {
  const error = { ...moduleEnv, SSDEV_APP_URL: 'not a URL ?password=s3cret' };

  expect(() => contextEnv(error)).toThrow(/SSDEV_APP_URL/);
  expect(() => contextEnv(error)).not.toThrow(/s3cret/);
});
