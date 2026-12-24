/* eslint-env jest */
const { resolveImages, resolveHostWithPrecedence } = require('./imageResolution');

const defaultImages = {
  host: 'ghcr.io/syntro-opensource/ssdev-host:8.4-apache',
  pi: 'ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache',
  copilot: 'ghcr.io/syntro-opensource/ssdev-agent-copilot:8.4-apache',
  opencode: 'ghcr.io/syntro-opensource/ssdev-agent-opencode:8.4-apache',
};

test('resolves default host and coding-agent images', () => {
  expect(resolveImages({})).toEqual(defaultImages);
});

test.each([
  ['8.4-apache', 'pi', undefined, '8.4-apache'],
  ['8.3-apache', 'pi', undefined, '8.3-apache'],
  ['8.5-apache', 'pi', '1.10.0-8.5-apache', '1.10.0-8.5-apache'],
  ['8.4-apache', 'copilot', undefined, '8.4-apache'],
  ['8.4-apache', 'opencode', undefined, '8.4-apache'],
  ['8.4-apache', 'pi', 'development', 'development'],
  ['8.5-apache', 'pi', '1.10.0-8.4-apache', '1.10.0-8.4-apache'],
])('resolves %s %s with explicit version %s', (hostVersion, agent, explicitVersion, expectedTag) => {
  const args = { 'host-version': hostVersion };
  if (explicitVersion !== undefined) args[`${agent}-version`] = explicitVersion;
  const images = resolveImages(args);

  expect(images[agent]).toBe(`ghcr.io/syntro-opensource/ssdev-agent-${agent}:${expectedTag}`);
  expect(images.host).toBe(`ghcr.io/syntro-opensource/ssdev-host:${hostVersion}`);
});

test('supports custom host and agent repositories, registry ports, and tags', () => {
  const images = resolveImages({
    'image-host': 'registry.example.com:5000/team/host',
    'host-version': '8.3-apache',
    'pi-image': 'myregistry.example.com/custom-pi',
    'pi-version': 'development',
    'copilot-image': 'registry.example.com:5000/custom-copilot',
  });

  expect(images).toEqual({
    host: 'registry.example.com:5000/team/host:8.3-apache',
    pi: 'myregistry.example.com/custom-pi:development',
    copilot: 'registry.example.com:5000/custom-copilot:8.3-apache',
    opencode: 'ghcr.io/syntro-opensource/ssdev-agent-opencode:8.3-apache',
  });
});

test('preserves legacy tagged Docker Hub hosts and derives agent tags', () => {
  expect(resolveImages({ 'image-host': 'syntrocontainer/silverstripe-dev:8.3-apache' })).toEqual({
    host: 'syntrocontainer/silverstripe-dev:8.3-apache',
    pi: 'ghcr.io/syntro-opensource/ssdev-agent-pi:8.3-apache',
    copilot: 'ghcr.io/syntro-opensource/ssdev-agent-copilot:8.3-apache',
    opencode: 'ghcr.io/syntro-opensource/ssdev-agent-opencode:8.3-apache',
  });
  expect(resolveImages({ 'image-host': 'registry.example.com:5000/team/host:8.5-apache' }).host)
    .toBe('registry.example.com:5000/team/host:8.5-apache');
});

test.each([
  ['CLI version', { cli: { 'host-version': '8.5-apache' }, project: { 'host-version': '8.4-apache' }, instanceHostVersion: '8.2-apache' }, 'example/host', '8.5-apache'],
  ['instance version over project version', { cli: {}, project: { 'host-version': '8.4-apache' }, instanceHostVersion: '8.2-apache' }, 'example/host', '8.2-apache'],
  ['project version without an instance', { cli: {}, project: { 'host-version': '8.4-apache' } }, 'example/host', '8.4-apache'],
  ['default version', { cli: {}, project: {} }, 'example/host', '8.4-apache'],
  ['CLI legacy tag', { cli: { 'image-host': 'example/cli:8.6-apache' }, project: { 'host-version': '8.4-apache' }, instanceHostVersion: '8.2-apache' }, 'example/cli', '8.6-apache'],
  ['instance version over project legacy tag', { cli: {}, project: { 'image-host': 'example/project:8.3-apache' }, instanceHostVersion: '8.2-apache' }, 'example/project', '8.2-apache'],
  [
    'full instance image over project repository',
    {
      cli: {},
      project: { 'image-host': 'example/project', 'host-version': '8.4-apache' },
      instanceHostVersion: '8.2-apache',
      instanceHostImage: 'example/running:8.2-apache',
    },
    'example/running',
    '8.2-apache',
  ],
  [
    'CLI repository over instance image',
    {
      cli: { 'image-host': 'example/cli' },
      project: {},
      instanceHostVersion: '8.2-apache',
      instanceHostImage: 'example/running:8.2-apache',
    },
    'example/cli',
    '8.2-apache',
  ],
  [
    'CLI version over instance image',
    {
      cli: { 'host-version': '8.5-apache' },
      project: {},
      instanceHostVersion: '8.2-apache',
      instanceHostImage: 'example/running:8.2-apache',
    },
    'example/running',
    '8.5-apache',
  ],
])('resolves host precedence: %s', (label, sources, repository, version) => {
  const host = resolveHostWithPrecedence({
    'image-host': 'example/host',
  }, { ...sources, sourcesProvided: true });
  expect(host).toEqual({ repository, version });
});

test('rejects conflicts within one host configuration source', () => {
  expect(() => resolveHostWithPrecedence({}, {
    cli: { 'image-host': 'example/host:8.3-apache', 'host-version': '8.4-apache' },
    project: {},
    sourcesProvided: true,
  })).toThrow(/image-host.*host-version.*Remove the tag/);
});

test('rejects a tagged host image combined with an explicit host version', () => {
  expect(() => resolveImages({
    'image-host': 'example/host:8.3-apache',
    'host-version': '8.4-apache',
  })).toThrow(/image-host.*host-version.*Remove the tag/);
});

test.each([
  [{ 'host-version': '8.4 apache' }, /host-version.*valid Docker tag/],
  [{ 'pi-version': 'bad tag' }, /pi-version.*valid Docker tag/],
  [{ 'pi-image': 'example/pi:latest' }, /pi-image.*without a Docker tag/],
  [{ 'image-host': 'example//host' }, /image-host.*valid Docker image repository/],
  [{ 'pi-image': 'registry.example.com:not-a-port/pi' }, /pi-image.*valid image/],
  [{ 'image-host': 'example/host@sha256:abc' }, /image-host.*without a digest/],
])('rejects invalid image configuration %#', (args, error) => {
  expect(() => resolveImages(args)).toThrow(error);
});
