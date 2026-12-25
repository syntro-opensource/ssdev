const DEFAULT_IMAGE_HOST = 'ghcr.io/syntro-opensource/ssdev-host';
const DEFAULT_HOST_VERSION = '8.4-apache';
const DEFAULT_AGENT_IMAGES = {
  pi: 'ghcr.io/syntro-opensource/ssdev-agent-pi',
  copilot: 'ghcr.io/syntro-opensource/ssdev-agent-copilot',
  opencode: 'ghcr.io/syntro-opensource/ssdev-agent-opencode',
};
const HOST_CONFIG = Symbol.for('ssdev.hostConfig');

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const camelCase = (name) => name.replace(/-([a-z])/g, (match, letter) => letter.toUpperCase());

function option(args, name) {
  const camel = camelCase(name);
  if (args[name] !== undefined) return args[name];
  if (hasOwn(args, camel)) return args[camel];
  return undefined;
}

function pickHostOptions(args = {}) {
  const result = {};
  ['image-host', 'host-version'].forEach((name) => {
    const value = option(args, name);
    if (value !== undefined) result[name] = value;
  });
  return result;
}

function invalid(optionName, value, expected) {
  throw new TypeError(`ssdev.${optionName} must be ${expected}; received ${JSON.stringify(value)}.`);
}

function conflictingHostOptions() {
  return new TypeError(
    'ssdev.image-host contains a Docker tag and ssdev.host-version is also set. '
    + 'Remove the tag from image-host and use host-version, or omit host-version '
    + 'to use the legacy tagged image.',
  );
}

function validateTag(tag, optionName) {
  if (typeof tag !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag)) {
    invalid(optionName, tag, 'a valid Docker tag (up to 128 characters)');
  }
  return tag;
}

function validateRegistry(registry, optionName) {
  const match = /^(?:\[([0-9A-Fa-f:]+)\]|([A-Za-z0-9.-]+?))(?::([0-9]+))?$/.exec(registry);
  if (!match) invalid(optionName, registry, 'a valid image repository');
  const hostname = match[1] || match[2];
  const port = match[3];
  const invalidHostname = !hostname || (match[1] === undefined && (
    hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')
    || !hostname.split('.').every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label))
  ));
  if (invalidHostname) {
    invalid(optionName, registry, 'a valid image registry');
  }
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) {
    invalid(optionName, registry, 'a valid registry port');
  }
}

function validateRepository(repository, optionName) {
  if (typeof repository !== 'string' || !repository || /\s/.test(repository)) {
    invalid(optionName, repository, 'a valid Docker image repository');
  }
  const components = repository.split('/');
  if (components.some((component) => !component)) {
    invalid(optionName, repository, 'a valid Docker image repository');
  }
  let pathComponents = components;
  const first = components[0];
  if (components.length > 1 && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    validateRegistry(first, optionName);
    pathComponents = components.slice(1);
  }
  const componentPattern = /^[a-z0-9]+(?:(?:[._]|__|[-]+)[a-z0-9]+)*$/;
  const invalidPath = pathComponents.some((component) => !componentPattern.test(component));
  if (!pathComponents.length || invalidPath) {
    invalid(optionName, repository, 'a valid Docker image repository');
  }
}

function parseImageReference(value, optionName, allowTag) {
  if (typeof value !== 'string' || !value || /\s/.test(value)) {
    invalid(optionName, value, 'a valid Docker image repository');
  }
  if (value.includes('@')) invalid(optionName, value, 'an image repository without a digest');
  const lastSlash = value.lastIndexOf('/');
  const lastColon = value.lastIndexOf(':');
  const tagged = lastColon > lastSlash;
  const repository = tagged ? value.slice(0, lastColon) : value;
  const tag = tagged ? value.slice(lastColon + 1) : undefined;
  validateRepository(repository, optionName);
  if (tagged) {
    validateTag(tag, optionName);
    if (!allowTag) {
      throw new TypeError(
        `ssdev.${optionName} must be an image repository without a Docker tag; `
        + 'use the corresponding version option instead.',
      );
    }
  }
  return { repository, tag };
}

function parseHostSource(source) {
  const configuredHost = source['image-host'];
  const configuredHostVersion = source['host-version'];
  const host = configuredHost === undefined
    ? undefined
    : parseImageReference(configuredHost, 'image-host', true);
  if (host && host.tag !== undefined && configuredHostVersion !== undefined) {
    throw conflictingHostOptions();
  }
  if (configuredHostVersion !== undefined) validateTag(configuredHostVersion, 'host-version');
  return { host, version: configuredHostVersion };
}

/**
 * Resolve host options without losing whether a value came from the CLI or
 * package configuration. Direct callers without source metadata retain the
 * original behaviour: host options in args are explicit.
 */
function resolveHostWithPrecedence(args = {}, {
  cli,
  project,
  instanceHostVersion,
  instanceHostImage,
  sourcesProvided = false,
} = {}) {
  const hasSources = sourcesProvided || cli !== undefined || project !== undefined;
  const cliSource = parseHostSource(hasSources ? (cli || {}) : pickHostOptions(args));
  const projectSource = parseHostSource(hasSources ? (project || {}) : {});
  const mergedHost = option(args, 'image-host');
  const fallbackHost = mergedHost === undefined
    ? undefined
    : parseImageReference(mergedHost, 'image-host', true);
  const instanceHost = instanceHostImage === undefined
    ? undefined
    : parseImageReference(instanceHostImage, 'host-image', true);
  const inheritedHostVersion = instanceHostVersion !== undefined
    ? instanceHostVersion
    : instanceHost && instanceHost.tag;
  const host = cliSource.host || instanceHost || projectSource.host || fallbackHost;
  let version;
  if (cliSource.version !== undefined) {
    version = cliSource.version;
  } else if (cliSource.host && cliSource.host.tag !== undefined) {
    version = cliSource.host.tag;
  } else if (inheritedHostVersion !== undefined) {
    version = inheritedHostVersion;
  } else if (projectSource.version !== undefined) {
    version = projectSource.version;
  } else if (projectSource.host && projectSource.host.tag !== undefined) {
    version = projectSource.host.tag;
  } else {
    version = DEFAULT_HOST_VERSION;
  }
  validateTag(version, 'host-version');
  return { repository: host ? host.repository : DEFAULT_IMAGE_HOST, version };
}

function hostArgs(host) {
  return { 'image-host': host.repository, 'host-version': host.version };
}

function resolveHost(args = {}) {
  const configuredHost = option(args, 'image-host');
  const configuredHostVersion = option(args, 'host-version');
  const host = parseImageReference(
    configuredHost === undefined ? DEFAULT_IMAGE_HOST : configuredHost,
    'image-host',
    true,
  );
  let hostVersion;
  if (host.tag !== undefined) {
    if (configuredHostVersion !== undefined) throw conflictingHostOptions();
    hostVersion = host.tag;
  } else {
    hostVersion = configuredHostVersion === undefined
      ? DEFAULT_HOST_VERSION
      : configuredHostVersion;
    validateTag(hostVersion, 'host-version');
  }
  return { repository: host.repository, version: hostVersion };
}

function resolveHostVersion(args = {}) {
  return resolveHost(args).version;
}

/**
 * Resolve all host and coding-agent image references from merged ssdev options.
 * A tagged image-host is a legacy form; its tag supplies host-version when that
 * option was not explicitly configured.
 */
function resolveImages(args = {}) {
  const host = resolveHost(args);
  const images = { host: `${host.repository}:${host.version}` };
  Object.entries(DEFAULT_AGENT_IMAGES).forEach(([agent, defaultImage]) => {
    const imageOption = `${agent}-image`;
    const versionOption = `${agent}-version`;
    const configuredImage = option(args, imageOption);
    const image = parseImageReference(
      configuredImage === undefined ? defaultImage : configuredImage,
      imageOption,
      false,
    );
    const configuredVersion = option(args, versionOption);
    const version = configuredVersion === undefined ? host.version : configuredVersion;
    validateTag(version, versionOption);
    images[agent] = `${image.repository}:${version}`;
  });
  return images;
}

module.exports = {
  DEFAULT_IMAGE_HOST,
  DEFAULT_HOST_VERSION,
  DEFAULT_AGENT_IMAGES,
  HOST_CONFIG,
  resolveImages,
  resolveHost,
  resolveHostVersion,
  resolveHostWithPrecedence,
  pickHostOptions,
  hostArgs,
  parseImageReference,
  validateTag,
};
