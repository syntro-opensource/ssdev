const execComposeWithTTY = require('../docker/execComposeWithTTY');

const DEFAULT_MODULE_RECIPE = 'silverstripe/installer:^6';

const PHP_SCRIPT = String.raw`
$payload = json_decode(base64_decode($argv[1] ?? ''), true, 512, JSON_THROW_ON_ERROR);
$root = $payload['root'] ?? '/var/www/html';
$marker = $root . '/.ssdev-initialized';
$moduleManifest = $payload['moduleManifest'] ?? '/workspace/module/composer.json';
$isInstalled = is_file($marker)
    && is_file($root . '/composer.json')
    && is_file($root . '/vendor/autoload.php');

$run = static function (array $command, ?string $workingDirectory = null): void {
    $process = proc_open($command, [0 => STDIN, 1 => STDOUT, 2 => STDERR], $pipes, $workingDirectory);
    if (!is_resource($process)) {
        throw new RuntimeException('Unable to start: ' . implode(' ', $command));
    }
    $exitCode = proc_close($process);
    if ($exitCode !== 0) {
        throw new RuntimeException('Command failed with exit code ' . $exitCode . ': ' . implode(' ', $command));
    }
};

$makeRootComposer = static function (array $base, string $moduleName, array $moduleDeps): array {
    $repositories = $base['repositories'] ?? [];
    if (!is_array($repositories)) {
        throw new RuntimeException('The recipe repositories setting must be an array.');
    }
    $base['repositories'] = array_merge([[
        'type' => 'path',
        'url' => '/workspace/module',
        'options' => [
            'symlink' => true,
            'reference' => 'config',
            'versions' => [$moduleName => 'dev-ssdev'],
        ],
    ]], $repositories);

    $base['require'] = $base['require'] ?? [];
    if (isset($base['require'][$moduleName]) && $base['require'][$moduleName] !== 'dev-ssdev') {
        throw new RuntimeException('The recipe already requires ' . $moduleName . ' with a different version constraint.');
    }
    $base['require'][$moduleName] = 'dev-ssdev';

    $base['require-dev'] = $base['require-dev'] ?? [];
    foreach ($moduleDeps as $name => $constraint) {
        if (isset($base['require-dev'][$name]) && $base['require-dev'][$name] !== $constraint) {
            $base['require-dev'][$name] .= ', ' . $constraint;
        } else {
            $base['require-dev'][$name] = $constraint;
        }
    }
    return $base;
};

$action = $payload['action'];
if ($action === 'build-config') {
    $configuration = $makeRootComposer($payload['base'], $payload['moduleName'], $payload['moduleDeps']);
    echo json_encode($configuration, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    exit(0);
}

$removePath = static function (string $path) use (&$removePath): void {
    if (is_link($path) || !is_dir($path)) {
        if (!unlink($path)) {
            throw new RuntimeException('Unable to remove incomplete installation path: ' . $path);
        }
        return;
    }
    foreach (scandir($path) as $entry) {
        if ($entry !== '.' && $entry !== '..') {
            $removePath($path . '/' . $entry);
        }
    }
    if (!rmdir($path)) {
        throw new RuntimeException('Unable to remove incomplete installation directory: ' . $path);
    }
};

$module = json_decode(file_get_contents($moduleManifest), true, 512, JSON_THROW_ON_ERROR);
$moduleName = $module['name'] ?? null;
if (!is_string($moduleName) || !preg_match('/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i', $moduleName)) {
    throw new RuntimeException('The module composer.json must contain a valid package name.');
}

if ($isInstalled && $action === 'ensure') {
    exit(0);
}

$baseComposer = $root . '/.ssdev-base-composer.json';
if (!$isInstalled) {
    foreach (scandir($root) as $entry) {
        if ($entry !== '.' && $entry !== '..') {
            $removePath($root . '/' . $entry);
        }
    }
    $recipe = $payload['recipe'];
    $run(['composer', 'create-project', '--no-install', '--no-interaction', $recipe, '.'], $root);
    if (!is_file($root . '/composer.json') || !copy($root . '/composer.json', $baseComposer)) {
        throw new RuntimeException('Unable to retain the recipe composer.json.');
    }
} elseif (!is_file($baseComposer)) {
    throw new RuntimeException('The saved base recipe composer.json is missing; use ssdev down -v to reset module mode.');
}

$base = json_decode(file_get_contents($baseComposer), true, 512, JSON_THROW_ON_ERROR);
$base = $makeRootComposer($base, $moduleName, $payload['moduleDeps']);

$candidate = $root . '/.ssdev-composer-candidate.json';
$candidateLock = $root . '/.ssdev-composer-candidate.lock';
$candidateJson = json_encode($base, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
if (file_put_contents($candidate, $candidateJson, LOCK_EX) === false) {
    throw new RuntimeException('Unable to write the generated composer.json.');
}

$previousComposer = getenv('COMPOSER');
putenv('COMPOSER=' . basename($candidate));
try {
    $run(['composer', 'update', '--no-interaction'], $root);
} catch (Throwable $error) {
    @unlink($candidate);
    @unlink($candidateLock);
    if ($previousComposer === false) {
        putenv('COMPOSER');
    } else {
        putenv('COMPOSER=' . $previousComposer);
    }
    throw $error;
}
if ($previousComposer === false) {
    putenv('COMPOSER');
} else {
    putenv('COMPOSER=' . $previousComposer);
}

if (!rename($candidate, $root . '/composer.json')) {
    throw new RuntimeException('Unable to activate the generated composer.json.');
}
if (is_file($candidateLock) && !rename($candidateLock, $root . '/composer.lock')) {
    throw new RuntimeException('Unable to activate the generated composer.lock.');
}
$run(['composer', 'vendor-expose', 'symlink'], $root);
if (file_put_contents($marker, "initialized\n", LOCK_EX) === false) {
    throw new RuntimeException('Unable to write the initialization marker.');
}
`;

function validateModuleDeps(moduleDeps) {
  if (moduleDeps === undefined || moduleDeps === null) return {};
  if (typeof moduleDeps !== 'object' || Array.isArray(moduleDeps)) {
    throw new TypeError('ssdev.module-deps must be an object of package names to version constraints.');
  }
  const invalidEntry = Object.entries(moduleDeps).find(([name, constraint]) => (
    !name.trim() || typeof constraint !== 'string' || !constraint.trim()
  ));
  if (invalidEntry) {
    throw new TypeError('Each ssdev.module-deps entry must have a package name and non-empty string constraint.');
  }
  return moduleDeps;
}

function provisionModule(args, config, action) {
  if (args.mode !== 'module') return Promise.resolve();
  const payload = {
    action,
    recipe: args.recipe || DEFAULT_MODULE_RECIPE,
    moduleDeps: validateModuleDeps(args['module-deps']),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64');
  return execComposeWithTTY('run', [
    '--rm',
    '--no-deps',
    'host',
    'php',
    '-r',
    PHP_SCRIPT,
    encodedPayload,
  ], config);
}

provisionModule.validateModuleDeps = validateModuleDeps;
provisionModule.phpScript = PHP_SCRIPT;
provisionModule.defaultRecipe = DEFAULT_MODULE_RECIPE;
module.exports = provisionModule;
