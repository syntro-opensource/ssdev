/* eslint-env jest */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, '../../.github/workflows/docker-images.yml'), 'utf8'));
const manifestStep = workflow.jobs.manifests.steps.find((step) => step.name === 'Create multi-platform manifests and promote validated tags');
const manifestScript = manifestStep.run;
const commit = 'a'.repeat(40);
const runId = '123';
const digests = {
  amd64: `sha256:${'b'.repeat(64)}`,
  arm64: `sha256:${'c'.repeat(64)}`,
};
const repositories = {
  host: 'ssdev-host',
  base: 'ssdev-agent-base',
  pi: 'ssdev-agent-pi',
  copilot: 'ssdev-agent-copilot',
  opencode: 'ssdev-agent-opencode',
};
const defaultAgentVersions = { pi: '1.11.0', copilot: '1.0.129', opencode: '2.6.7' };
const temporaryDirectories = [];

function makeWorkspace() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ssdev-manifest-test-'));
  temporaryDirectories.push(directory);
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), [
    '#!/usr/bin/env node',
    "require('fs').appendFileSync(process.env.DOCKER_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/usr/bin/env bash',
    'printf "%s\\n" "$*" >> "$GIT_LOG"',
    'if [ "$1" = fetch ]; then exit "$GIT_FETCH_STATUS"; fi',
    'if [ "$1" = rev-parse ]; then',
    '  if [ "$GIT_REV_PARSE_STATUS" = 1 ]; then exit 1; fi',
    '  printf "%s\\n" "$BRANCH_HEAD";',
    'fi',
  ].join('\n'), { mode: 0o755 });
  return {
    directory,
    bin,
    dockerLog: path.join(directory, 'docker.log'),
    gitLog: path.join(directory, 'git.log'),
  };
}

function makeArtifact(architecture, options = {}) {
  const artifactCommit = options.commit || commit;
  const artifactRun = options.run || runId;
  const attempt = options.attempt || 1;
  const phpVersion = options.php || '8.4';
  const images = {};
  Object.entries(repositories).forEach(([name, repository]) => {
    images[name] = {
      ref: `ghcr.io/syntro-opensource/${repository}:sha-${artifactCommit}-${artifactRun}-${attempt}-${architecture}-${phpVersion}-apache`,
      digest: digests[architecture],
    };
  });
  return {
    build_id: `sha-${artifactCommit}-${artifactRun}-${attempt}`,
    php_version: phpVersion,
    architecture,
    agent_versions: options.agentVersions || defaultAgentVersions,
    images,
  };
}

function writeArtifacts(workspace, amd64Options = {}, arm64Options = {}) {
  [['amd64', amd64Options], ['arm64', arm64Options]].forEach(([architecture, options]) => {
    const artifactDirectory = path.join(workspace.directory, 'artifacts', architecture);
    fs.mkdirSync(path.join(artifactDirectory, 'validation'), { recursive: true });
    fs.writeFileSync(path.join(artifactDirectory, 'build.json'), JSON.stringify(makeArtifact(architecture, options)));
    fs.writeFileSync(path.join(artifactDirectory, 'validation', architecture), 'validated\n');
  });
}

function runManifest(workspace, options = {}) {
  return spawnSync('bash', ['-c', manifestScript], {
    cwd: workspace.directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${workspace.bin}:${process.env.PATH}`,
      DOCKER_LOG: workspace.dockerLog,
      GIT_LOG: workspace.gitLog,
      PHP_VERSION: '8.4',
      BRANCH: options.branch || 'master',
      WORKFLOW_COMMIT: options.workflowCommit || commit,
      WORKFLOW_RUN_ID: options.workflowRunId || runId,
      BRANCH_HEAD: options.branchHead || commit,
      GIT_FETCH_STATUS: options.gitFetchStatus || '0',
      GIT_REV_PARSE_STATUS: options.gitRevParseStatus || '0',
    },
  });
}

function dockerCalls(workspace) {
  if (!fs.existsSync(workspace.dockerLog)) return [];
  return fs.readFileSync(workspace.dockerLog, 'utf8').trim().split('\n').filter(Boolean)
    .map(JSON.parse);
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
  }
});

test('accepts matching architecture artifacts from different attempts', () => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace, { attempt: 1 }, { attempt: 2 });

  const result = runManifest(workspace);

  expect(result.status).toBe(0);
  const calls = dockerCalls(workspace);
  expect(calls).toHaveLength(5);
  const buildTag = `ghcr.io/syntro-opensource/ssdev-host:sha-${commit}-${runId}-8.4-apache`;
  expect(calls[0]).toContain(buildTag);
  expect(calls[0]).not.toContain(`ghcr.io/syntro-opensource/ssdev-host:sha-${commit}-${runId}-1-8.4-apache`);
  expect(calls[0]).toContain(`ghcr.io/syntro-opensource/ssdev-host@${digests.amd64}`);
  expect(calls[0]).toContain(`ghcr.io/syntro-opensource/ssdev-host@${digests.arm64}`);
});

test.each([
  ['commit SHA', { commit: 'c'.repeat(40) }],
  ['workflow run ID', { run: '124' }],
  ['PHP version', { php: '8.3' }],
  ['agent versions', { agentVersions: { ...defaultAgentVersions, pi: 'different' } }],
])('rejects artifacts with a different %s', (label, arm64Options) => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace, { attempt: 1 }, { attempt: 1, ...arm64Options });

  const result = runManifest(workspace);

  expect(result.status).not.toBe(0);
  expect(dockerCalls(workspace)).toHaveLength(0);
});

test.each(Object.keys(repositories))('rejects a non-GHCR artifact reference for %s', (image) => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace);
  const metadataPath = path.join(workspace.directory, 'artifacts', 'amd64', 'build.json');
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  metadata.images[image].ref = `syntrocontainer/${repositories[image]}:invalid`;
  fs.writeFileSync(metadataPath, JSON.stringify(metadata));

  const result = runManifest(workspace);

  expect(result.status).not.toBe(0);
  expect(dockerCalls(workspace)).toHaveLength(0);
});

test('skips regular and version-specific tags for an outdated workflow commit', () => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace);

  const result = runManifest(workspace, { branchHead: 'f'.repeat(40) });

  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/outdated|not current/i);
  const calls = dockerCalls(workspace);
  expect(calls).toHaveLength(5);
  calls.forEach((call) => {
    expect(call.filter((argument) => argument === '-t')).toHaveLength(1);
  });
  expect(calls.flat()).not.toContain('ghcr.io/syntro-opensource/ssdev-host:8.4-apache');
  expect(calls.flat()).not.toContain('ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache');
  expect(calls.flat()).not.toContain('ghcr.io/syntro-opensource/ssdev-agent-pi:1.11.0-8.4-apache');
});

test('retains build-specific manifests when the branch HEAD cannot be resolved', () => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace);

  const result = runManifest(workspace, { gitRevParseStatus: '1' });

  expect(result.status).toBe(0);
  expect(result.stderr).toMatch(/could not resolve/i);
  const calls = dockerCalls(workspace);
  expect(calls).toHaveLength(5);
  calls.forEach((call) => {
    expect(call.filter((argument) => argument === '-t')).toHaveLength(1);
  });
});

test('allows regular host and agent tags on authorised development branches', () => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace);

  const result = runManifest(workspace, { branch: 'update-docker-images-for-agents' });

  expect(result.status).toBe(0);
  const calls = dockerCalls(workspace);
  expect(calls[0]).toContain('ghcr.io/syntro-opensource/ssdev-host:8.4-apache');
  expect(calls[1]).toContain('ghcr.io/syntro-opensource/ssdev-agent-base:8.4-apache');
  expect(calls[2]).toContain('ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache');
  expect(calls[2]).toContain('ghcr.io/syntro-opensource/ssdev-agent-pi:1.11.0-8.4-apache');
});

test('keeps other branches limited to build-specific tags', () => {
  const workspace = makeWorkspace();
  writeArtifacts(workspace);

  const result = runManifest(workspace, { branch: 'feature/ghcr' });

  expect(result.status).toBe(0);
  const calls = dockerCalls(workspace);
  expect(calls).toHaveLength(5);
  calls.forEach((call) => {
    expect(call.filter((argument) => argument === '-t')).toHaveLength(1);
  });
  expect(calls.flat()).not.toContain('ghcr.io/syntro-opensource/ssdev-host:8.4-apache');
  expect(calls.flat()).not.toContain('ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache');
});
