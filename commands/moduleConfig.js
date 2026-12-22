const fs = require('fs');
const path = require('path');

const DEFAULT_MODULE_RECIPE = 'silverstripe/installer:^6';
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function validateModuleDeps(moduleDeps) {
  let parsedModuleDeps = moduleDeps;
  if (parsedModuleDeps === undefined || parsedModuleDeps === null) return {};
  if (typeof parsedModuleDeps === 'string') {
    try {
      parsedModuleDeps = JSON.parse(parsedModuleDeps);
    } catch (error) {
      // The object validation below reports invalid CLI values consistently.
    }
  }
  if (typeof parsedModuleDeps !== 'object' || Array.isArray(parsedModuleDeps)) {
    throw new TypeError('ssdev.module-deps must be an object of package names to version constraints.');
  }
  const invalidEntry = Object.entries(parsedModuleDeps).find(([name, constraint]) => (
    !name.trim() || typeof constraint !== 'string' || !constraint.trim()
  ));
  if (invalidEntry) {
    throw new TypeError('Each ssdev.module-deps entry must have a package name and non-empty string constraint.');
  }
  return parsedModuleDeps;
}

function validateModuleApp(moduleApp) {
  if (moduleApp === undefined) return undefined;
  if (typeof moduleApp !== 'string' || !moduleApp.trim()) {
    throw new TypeError('ssdev.module-app must be a non-empty relative path within the module repository.');
  }
  return moduleApp;
}

function readPackage(moduleRoot) {
  const packagePath = path.join(moduleRoot, 'package.json');
  let contents;
  try {
    contents = fs.readFileSync(packagePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, ssdev: undefined };
    throw error;
  }
  let packageJson;
  try {
    packageJson = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Could not parse ${packagePath}: ${error.message}`);
  }
  if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson)) {
    throw new TypeError(`${packagePath} must contain a JSON object.`);
  }
  const { ssdev } = packageJson;
  if (ssdev !== undefined && (ssdev === null || typeof ssdev !== 'object' || Array.isArray(ssdev))) {
    throw new TypeError('ssdev configuration in package.json must be an object.');
  }
  return { exists: true, ssdev: ssdev || {} };
}

function configFromArgs(args) {
  return {
    recipe: args.recipe || DEFAULT_MODULE_RECIPE,
    moduleDeps: validateModuleDeps(args['module-deps']),
    ...(args['module-app'] !== undefined
      ? { moduleApp: validateModuleApp(args['module-app']) } : {}),
  };
}

function rawOptionValue(optionArgs, option) {
  const prefix = `--${option}`;
  let found = false;
  let value;
  optionArgs.forEach((argument, index) => {
    if (argument === prefix && index + 1 < optionArgs.length
      && !optionArgs[index + 1].startsWith('--')) {
      value = optionArgs[index + 1];
      found = true;
    } else if (argument.startsWith(`${prefix}=`)) {
      value = argument.slice(prefix.length + 1);
      found = true;
    }
  });
  return found ? value : undefined;
}

function dottedModuleDeps(optionArgs) {
  const prefix = '--module-deps.';
  const overrides = {};
  optionArgs.forEach((argument, index) => {
    if (!argument.startsWith(prefix)) return;
    const assignment = argument.slice(prefix.length);
    const separator = assignment.indexOf('=');
    const name = separator === -1 ? assignment : assignment.slice(0, separator);
    const value = separator === -1 ? optionArgs[index + 1] : assignment.slice(separator + 1);
    if (name && value !== undefined && !value.startsWith('--')) overrides[name] = value;
  });
  return overrides;
}

function cliOverrides(rawArgs, { command, commandIndex: suppliedCommandIndex } = {}) {
  const names = {
    recipe: 'recipe',
    'module-deps': 'moduleDeps',
    'module-app': 'moduleApp',
  };
  const doubleDash = rawArgs.indexOf('--');
  const optionArgs = doubleDash === -1 ? rawArgs : rawArgs.slice(0, doubleDash);
  let commandIndex = suppliedCommandIndex;
  if (commandIndex === undefined) commandIndex = command ? rawArgs.indexOf(command) : -1;
  const globalArgs = commandIndex === -1 ? optionArgs : optionArgs.slice(0, commandIndex);
  const overrides = {};
  Object.entries(names).forEach(([option, key]) => {
    const value = rawOptionValue(globalArgs, option);
    if (value === undefined) return;
    overrides[key] = key === 'moduleDeps' ? validateModuleDeps(value) : value;
  });
  const dotted = dottedModuleDeps(globalArgs);
  if (Object.keys(dotted).length > 0) overrides.moduleDepsDotted = validateModuleDeps(dotted);
  return overrides;
}

function resolveModuleConfig(moduleRoot, { overrides = {}, fallback = {} } = {}) {
  const packageConfig = readPackage(moduleRoot);
  const fileConfig = packageConfig.ssdev || {};
  const explicit = { ...overrides };
  if (hasOwn(explicit, 'module-deps') && !hasOwn(explicit, 'moduleDeps')) {
    explicit.moduleDeps = explicit['module-deps'];
  }
  if (hasOwn(explicit, 'module-app') && !hasOwn(explicit, 'moduleApp')) {
    explicit.moduleApp = explicit['module-app'];
  }
  const value = (key, fileKey = key) => {
    if (hasOwn(explicit, key)) return explicit[key];
    if (packageConfig.exists && hasOwn(fileConfig, fileKey)) return fileConfig[fileKey];
    if (!packageConfig.exists && hasOwn(fallback, key)) return fallback[key];
    return undefined;
  };
  const recipe = value('recipe') || DEFAULT_MODULE_RECIPE;
  if (typeof recipe !== 'string' || !recipe.trim()) {
    throw new TypeError('ssdev.recipe must be a non-empty string.');
  }
  let moduleDeps = hasOwn(explicit, 'moduleDeps')
    ? validateModuleDeps(explicit.moduleDeps)
    : validateModuleDeps(value('moduleDeps', 'module-deps'));
  if (hasOwn(explicit, 'moduleDepsDotted')) {
    moduleDeps = {
      ...moduleDeps,
      ...validateModuleDeps(explicit.moduleDepsDotted),
    };
  }
  const moduleApp = validateModuleApp(value('moduleApp', 'module-app'));
  return {
    recipe,
    moduleDeps,
    moduleApp,
    preserveModuleApp: !packageConfig.exists && !hasOwn(explicit, 'moduleApp') && moduleApp === undefined,
  };
}

module.exports = {
  DEFAULT_MODULE_RECIPE,
  validateModuleDeps,
  validateModuleApp,
  readPackage,
  configFromArgs,
  cliOverrides,
  resolveModuleConfig,
};
