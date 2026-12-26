const SENSITIVE_URL_PARAMETER = /(token|secret|passw|credential|key|session|sig|auth)/i;

// The context renders the URL, so it must never carry credentials or secrets.
// Messages stay generic: the raw value could itself contain secrets.
function validateAppUrl(appUrl) {
  let url;
  try {
    url = new URL(appUrl);
  } catch (error) {
    throw new Error('SSDEV_APP_URL is not a valid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) {
    throw new Error('SSDEV_APP_URL must be an HTTP(S) URL');
  }
  if (url.username || url.password) {
    throw new Error('SSDEV_APP_URL must not embed credentials');
  }
  // Fragments can carry OAuth-style access tokens just like the query.
  const sensitiveNames = [
    ...Array.from(url.searchParams.keys()),
    ...Array.from(new URLSearchParams(url.hash.replace(/^#/, '')).keys()),
  ];
  sensitiveNames.forEach((name) => {
    if (SENSITIVE_URL_PARAMETER.test(name)) {
      throw new Error(`SSDEV_APP_URL must not contain the sensitive parameter: ${name}`);
    }
  });
}

const REQUIRED_VARIABLES = {
  mode: 'SSDEV_MODE',
  projectDir: 'SSDEV_PROJECT_DIR',
  appDir: 'SSDEV_APP_DIR',
  vendorDir: 'SSDEV_VENDOR_DIR',
  binDir: 'SSDEV_BIN_DIR',
  appUrl: 'SSDEV_APP_URL',
};

// Renders only these six variables; the process environment is never dumped.
function contextEnv(env) {
  const values = Object.entries(REQUIRED_VARIABLES).reduce((current, [key, name]) => {
    const value = typeof env[name] === 'string' ? env[name].trim() : '';
    if (!value) throw new Error(`${name} is not set; cannot generate the ssdev agent context`);
    return { ...current, [key]: value };
  }, {});
  if (!['project', 'module'].includes(values.mode)) {
    throw new Error("SSDEV_MODE must be either 'project' or 'module'; cannot generate the ssdev agent context");
  }
  validateAppUrl(values.appUrl);
  return values;
}

function environmentSection(values) {
  return [
    '# ssdev Development Environment',
    '',
    'You are running inside an ssdev coding-agent container.',
    '',
    '## Environment',
    '',
    `- SSDEV_MODE=${values.mode}`,
    `- SSDEV_PROJECT_DIR=${values.projectDir}`,
    `- SSDEV_APP_DIR=${values.appDir}`,
    `- SSDEV_VENDOR_DIR=${values.vendorDir}`,
    `- SSDEV_BIN_DIR=${values.binDir}`,
    `- SSDEV_APP_URL=${values.appUrl}`,
  ];
}

function projectSections(values) {
  return [
    '',
    `Work in "${values.projectDir}". This checkout is the Silverstripe application.`,
    'Inspect dependencies in "$SSDEV_VENDOR_DIR". PATH searches system',
    'tools first, then "$SSDEV_BIN_DIR".',
    '',
    '## Development Commands',
    '',
    "Use the project's scripts and check tool availability first.",
    'Examples when installed include command -v phpunit, phpunit,',
    'phpstan analyse, phpcs and npm run build. Use "$SSDEV_BIN_DIR/phpunit"',
    'to select the application binary explicitly. Do not install missing',
    'dependencies automatically.',
    '',
    'Direct commands use the current directory. The internal proxy runs',
    'ssdev exec -- composer show and ssdev run -- vendor/bin/phpunit',
    'locally in "$SSDEV_APP_DIR" without changing your working directory.',
  ];
}

function moduleSections() {
  return [
    '',
    'The current repository contains a Silverstripe module.',
    '',
    'A separate Silverstripe application has been provisioned for',
    'developing and testing this module. The module is already integrated',
    'into this application.',
    '',
    '## Source Code',
    '',
    'Make module source code changes within "$SSDEV_PROJECT_DIR".',
    '',
    'The application in "$SSDEV_APP_DIR" is managed by ssdev.',
    'Avoid modifying generated application files as part of a module',
    'implementation. Such changes may be lost during reprovisioning.',
    '',
    "Inspect the generated application's vendor directory",
    '"$SSDEV_VENDOR_DIR" when researching framework classes and',
    'installed dependencies.',
    '',
    '## Development Commands',
    '',
    'Direct commands use the current directory. Run composer validate',
    'and project scripts such as npm run build from the module checkout.',
    'The generated application supplies the Composer dependencies.',
    'PATH searches system tools first, then "$SSDEV_BIN_DIR". Invoke',
    'module-local tools explicitly. Check availability before use.',
    '',
    'The internal proxy runs ssdev exec and ssdev run commands in',
    '"$SSDEV_APP_DIR" inside this agent container. It leaves your working',
    'directory unchanged. Use the following examples when the tools are',
    'installed.',
    '',
    '- ssdev exec -- composer show',
    '- ssdev exec -- vendor/bin/phpunit "$SSDEV_PROJECT_DIR/tests"',
    '- ssdev exec -- phpstan analyse "$SSDEV_PROJECT_DIR/src"',
    '- ssdev exec -- phpcs "$SSDEV_PROJECT_DIR/src"',
    '',
    "Only when requested, edit ssdev.module-deps in the module's package.json",
    'and run ssdev update-module-deps. New binaries are available immediately.',
    'Do not install missing dependencies automatically.',
  ];
}

function commonSections(values) {
  return [
    '',
    '## Browser Access',
    '',
    `Use the separate webserver at "$SSDEV_APP_URL" (${values.appUrl}).`,
    'Run ssdev url to print the effective application URL.',
    'localhost refers to the agent container. Use the existing server with',
    'Playwright and Chromium.',
    '',
    '    playwright screenshot --browser chromium "$SSDEV_APP_URL" /tmp/application.png',
    '',
    '## Git Repository',
    '',
    'Work exclusively within the mounted checkout at "$SSDEV_PROJECT_DIR".',
    'Do not create or switch to additional Git worktrees. Additional worktrees',
    'require separate ssdev instances, provisioned and managed by the external',
    'caller that started this container.',
    '',
    '## Environment Limitations',
    '',
    'Container lifecycle management is performed externally.',
    'Docker and Docker Compose are unavailable inside this container.',
    '',
    `Respect existing ${values.mode} instructions and development conventions.`,
  ];
}

function renderAgentContext(values) {
  const sections = [
    ...environmentSection(values),
    ...(values.mode === 'module' ? moduleSections() : projectSections(values)),
    ...commonSections(values),
  ];
  return `${sections.join('\n')}\n`;
}

module.exports = { contextEnv, renderAgentContext };
