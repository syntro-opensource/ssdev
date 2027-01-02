/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');

const root = path.join(__dirname, '..');
const matrix = JSON.parse(fs.readFileSync(path.join(root, 'docker', 'php-versions.json'), 'utf8'));
const workflows = [
  YAML.parse(fs.readFileSync(path.join(root, '.github', 'workflows', 'linter.yml'), 'utf8')),
  YAML.parse(fs.readFileSync(path.join(root, '.github', 'workflows', 'docker-images.yml'), 'utf8')),
];

function prepareScript(workflow) {
  const step = workflow.jobs.prepare.steps.find(
    (candidate) => candidate.name === 'Validate and export the central matrix',
  );
  expect(step).toBeDefined();
  return step.run;
}

function runPrepare(script, phpMatrix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-php-matrix-'));
  const output = path.join(directory, 'github-output');
  fs.mkdirSync(path.join(directory, 'docker'));
  fs.writeFileSync(
    path.join(directory, 'docker', 'php-versions.json'),
    JSON.stringify(phpMatrix),
  );
  try {
    const result = spawnSync('bash', ['-c', script], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: output },
    });
    return {
      ...result,
      output: fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '',
    };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test.each(workflows.map((workflow, index) => [index, workflow]))(
  'validates and exports the configured test PHP version in workflow %s',
  (index, workflow) => {
    const result = runPrepare(prepareScript(workflow), matrix);
    expect(result.status).toBe(0);
    expect(result.output).toContain(`test_php_version=${matrix.test}`);
    if (index === 1) expect(result.output).toContain(`matrix=${JSON.stringify(matrix.versions)}`);
  },
);

test.each(workflows.map((workflow, index) => [index, workflow]))(
  'rejects an unsupported test PHP version in workflow %s',
  (index, workflow) => {
    const invalid = { ...matrix, test: '8.1' };
    const result = runPrepare(prepareScript(workflow), invalid);
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain('test_php_version=');
  },
);

test.each(workflows.map((workflow, index) => [index, workflow]))(
  'rejects a missing or non-string test PHP version in workflow %s',
  (index, workflow) => {
    const missing = { ...matrix };
    delete missing.test;
    expect(runPrepare(prepareScript(workflow), missing).status).not.toBe(0);
    expect(runPrepare(prepareScript(workflow), { ...matrix, test: 8.2 }).status).not.toBe(0);
  },
);

test('PHP lint, PHPUnit and PHPCS jobs consume the prepared test version', () => {
  const linter = workflows[0];
  ['php-lint', 'phpunit', 'phpcs'].forEach((jobName) => {
    const job = linter.jobs[jobName];
    expect(job.needs).toBe('prepare');
    const phpSetup = job.steps.find((step) => step.uses === 'shivammathur/setup-php@v2');
    // eslint-disable-next-line no-template-curly-in-string
    expect(phpSetup.with['php-version']).toBe('${{ needs.prepare.outputs.test_php_version }}');
  });
});

test('PHPCS and PHPCBF scripts target the structured PHP tree', () => {
  const composer = JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'));
  expect(composer.scripts.phpcs).toBe('phpcs --standard=phpcs.xml php');
  expect(composer.scripts.phpcbf).toBe('phpcbf --standard=phpcs.xml php');
  expect(composer.scripts.test).toBe('phpunit');
});
