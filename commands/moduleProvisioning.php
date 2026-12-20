<?php

/**
 * Provision or update the module-mode Silverstripe instance inside the host container.
 *
 * The first argument is a base64-encoded JSON payload containing the action,
 * recipe, module dependencies, and optional development app path. The managed
 * instance and its completion marker live in the persistent runtime volume; the
 * module repository is mounted separately and is not modified by this script.
 * An existing installation is reused for the "ensure" action, while "update"
 * regenerates the root Composer configuration and updates its dependencies.
 */
$payload = (array) json_decode(base64_decode($argv[1] ?? ''), false, 512, JSON_THROW_ON_ERROR);
$root = $payload['root'] ?? '/var/www/html';
$marker = $root . '/.ssdev-initialized';
$moduleManifest = $payload['moduleManifest'] ?? '/workspace/module/composer.json';
$moduleRoot = dirname($moduleManifest);
$isInstalled = is_file($marker)
    && is_file($root . '/composer.json')
    && is_file($root . '/vendor/autoload.php');

/**
 * Run a command with inherited standard streams and without a shell.
 *
 * @param list<string> $command Executable and its arguments.
 * @param string|null $workingDirectory Working directory for the process.
 * @throws RuntimeException If the process cannot start or exits unsuccessfully.
 */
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

/**
 * Intersect two Composer constraints, preserving OR groups in both expressions.
 *
 * Composer gives AND higher precedence than OR and does not support grouping
 * parentheses, so distribute each alternative across the other expression.
 * Composer still parses and resolves the resulting constraints.
 *
 * @param string $left Recipe requirement.
 * @param string $right Additional development requirement.
 * @return string Composer constraint representing both requirements.
 */
$intersectConstraints = static function (string $left, string $right): string {
    $alternatives = [];
    foreach (preg_split('/\s*\|\|?\s*/', trim($left)) as $leftGroup) {
        foreach (preg_split('/\s*\|\|?\s*/', trim($right)) as $rightGroup) {
            $alternatives[] = $leftGroup . ', ' . $rightGroup;
        }
    }
    return implode(' || ', $alternatives);
};

/**
 * Build the managed root Composer configuration from the original recipe.
 *
 * The local module is registered as a symlinked path repository. When the recipe
 * already requires it, Composer infers its version from the checkout and checks
 * it against the preserved recipe constraint. Otherwise the local package uses
 * the internal dev-ssdev version. Additional development requirements must not
 * overlap runtime requirements; overlaps with recipe development requirements
 * are combined so Composer can resolve any conflicts.
 *
 * @param stdClass $base Original recipe Composer configuration.
 * @param string $moduleName Composer package name of the local module.
 * @param array<string, string> $moduleDeps Additional development requirements.
 * @return stdClass The generated root Composer configuration.
 * @throws RuntimeException If the recipe configuration conflicts with the module.
 */
$makeRootComposer = static function (stdClass $base, string $moduleName, array $moduleDeps) use ($intersectConstraints): stdClass {
    $repositories = $base->repositories ?? [];
    if (!is_array($repositories) && !is_object($repositories)) {
        throw new RuntimeException('The recipe repositories setting must be an array or object.');
    }
    $base->require = $base->require ?? new stdClass();
    if (!is_object($base->require) || (isset($base->{'require-dev'}) && !is_object($base->{'require-dev'}))) {
        throw new RuntimeException('The recipe require and require-dev settings must be objects.');
    }
    $recipeRequirement = $base->require->$moduleName ?? $base->{'require-dev'}->$moduleName ?? null;
    $pathOptions = [
        'symlink' => true,
        'reference' => 'config',
    ];
    if ($recipeRequirement === null) {
        $pathOptions['versions'] = [$moduleName => 'dev-ssdev'];
    }
    $pathRepository = (object) [
        'type' => 'path',
        'url' => '/workspace/module',
        'options' => (object) $pathOptions,
    ];
    if (is_object($repositories)) {
        $name = 'ssdev-module';
        while (property_exists($repositories, $name)) {
            $name .= '-local';
        }
        $base->repositories = (object) ([$name => $pathRepository] + (array) $repositories);
    } else {
        $base->repositories = array_merge([$pathRepository], $repositories);
    }

    if ($recipeRequirement === null) {
        $base->require->$moduleName = 'dev-ssdev';
    }

    foreach ($moduleDeps as $name => $constraint) {
        if (property_exists($base->require, $name)) {
            throw new RuntimeException('Package ' . $name . ' is already a runtime requirement and cannot be specified in ssdev.module-deps.');
        }
    }

    if ($moduleDeps !== [] && !isset($base->{'require-dev'})) {
        $base->{'require-dev'} = new stdClass();
    }
    foreach ($moduleDeps as $name => $constraint) {
        if (isset($base->{'require-dev'}->$name) && $base->{'require-dev'}->$name !== $constraint) {
            $base->{'require-dev'}->$name = $intersectConstraints($base->{'require-dev'}->$name, $constraint);
        } else {
            $base->{'require-dev'}->$name = $constraint;
        }
    }
    return $base;
};

$action = $payload['action'];
if ($action === 'build-config') {
    $configuration = $makeRootComposer($payload['base'], $payload['moduleName'], (array) $payload['moduleDeps']);
    echo json_encode($configuration, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    exit(0);
}

// Resolve the source before touching the managed volume, including on retries.
$appPath = $payload['moduleApp'] ?? null;
$appTarget = null;
if ($appPath !== null) {
    if (!is_string($appPath) || trim($appPath) === '' || str_contains($appPath, "\0")
        || str_contains($appPath, '\\') || $appPath[0] === '/' || preg_match('/^[a-zA-Z]:/', $appPath)) {
        throw new RuntimeException('ssdev.module-app must be a non-empty relative path within the module repository.');
    }
    $realModuleRoot = realpath($moduleRoot);
    $realApp = realpath($moduleRoot . '/' . $appPath);
    if ($realModuleRoot === false || $realApp === false || !is_dir($realApp)) {
        throw new RuntimeException('ssdev.module-app must point to an existing directory inside the module repository.');
    }
    if (!str_starts_with($realApp, $realModuleRoot . '/')) {
        throw new RuntimeException('ssdev.module-app must resolve to a subdirectory of the module repository.');
    }
    $appTarget = $moduleRoot . substr($realApp, strlen($realModuleRoot));
}

$appLink = $root . '/dev-app';
$appOwner = $root . '/.ssdev-dev-app';
/**
 * Synchronize the optional development-app symlink in the runtime volume.
 *
 * The ownership record identifies the link ssdev may update or remove. Files,
 * directories, and symlinks not matching that record are never replaced.
 *
 * @throws RuntimeException If a conflict or filesystem operation prevents synchronization.
 */
$syncApp = static function () use ($root, $appTarget, $appLink, $appOwner): void {
    /**
     * Adjust the managed symlink's ownership when required by Linux link protection.
     *
     * Only the symlink is changed; its target and the module source are untouched.
     *
     * @throws RuntimeException If the link cannot be inspected or its ownership changed.
     */
    $prepareLink = static function () use ($root, $appLink): void {
        clearstatcache(true, $appLink);
        $parent = stat($root);
        $link = lstat($appLink);
        if ($parent === false || $link === false) {
            throw new RuntimeException('Unable to inspect dev-app link ownership.');
        }
        // Linux protects links in sticky, world-writable directories unless their
        // owner matches the directory owner or the user following the link.
        if (($parent['mode'] & 01002) === 01002 && $link['uid'] !== $parent['uid']
            && function_exists('posix_geteuid') && posix_geteuid() === 0) {
            if (!function_exists('lchown') || !lchown($appLink, $parent['uid'])) {
                throw new RuntimeException('Unable to set ownership of the managed dev-app symlink.');
            }
        }
    };
    $owner = is_file($appOwner) && !is_link($appOwner) ? file_get_contents($appOwner) : false;
    $isLink = is_link($appLink);
    $owned = $isLink && $owner !== false && readlink($appLink) === $owner;
    if ($appTarget === null) {
        if ($owned && !unlink($appLink)) {
            throw new RuntimeException('Unable to remove the managed dev-app link.');
        }
        if (!$isLink && !file_exists($appLink) && $owner !== false) {
            @unlink($appOwner);
        } elseif ($owned) {
            @unlink($appOwner);
        }
        return;
    }
    if (($isLink || file_exists($appLink)) && !$owned) {
        throw new RuntimeException('Cannot manage dev-app: /var/www/html/dev-app already exists and is not owned by ssdev.');
    }
    if ($owned && $owner === $appTarget) {
        $prepareLink();
        return;
    }
    if ($owned && !unlink($appLink)) {
        throw new RuntimeException('Unable to replace the managed dev-app link.');
    }
    if (is_link($appOwner) || (file_exists($appOwner) && !is_file($appOwner))) {
        throw new RuntimeException('Cannot record ownership of the dev-app link.');
    }
    if (file_put_contents($appOwner, $appTarget, LOCK_EX) === false) {
        throw new RuntimeException('Unable to record ownership of the dev-app link.');
    }
    if (!symlink($appTarget, $appLink)) {
        throw new RuntimeException('Unable to create the managed dev-app link.');
    }
    $prepareLink();
};

/**
 * Remove an incomplete installation path recursively without following symlinks.
 *
 * @param string $path File, directory, or symlink inside the runtime volume.
 * @throws RuntimeException If a path cannot be removed.
 */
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

/**
 * Prepare the managed asset tree for the configured Apache worker.
 *
 * Repairs ownership and owner permissions when the necessary POSIX functions
 * and privileges are available. Existing asset symlinks are not followed.
 *
 * @throws RuntimeException If the user cannot be resolved or assets cannot be prepared.
 */
$prepareAssets = static function () use ($root): void {
    // The default Apache image starts Composer as root but serves requests as www-data.
    $webUser = getenv('APACHE_RUN_USER') ?: (is_file('/etc/apache2/envvars') ? 'www-data' : null);
    if ($webUser === null || !function_exists('posix_getpwnam') || !function_exists('posix_geteuid')) {
        return;
    }
    $user = posix_getpwnam($webUser);
    if ($user === false) {
        throw new RuntimeException('Unable to resolve Apache user ' . $webUser . ' for asset permissions.');
    }
    if (posix_geteuid() !== 0 && posix_geteuid() !== $user['uid']) {
        return;
    }
    $public = $root . '/public';
    $assets = $public . '/assets';
    if (!is_dir($public) || is_link($public)) {
        return;
    }
    if (is_link($assets)) {
        throw new RuntimeException('Cannot adjust asset permissions: public/assets is a symlink.');
    }
    if (!is_dir($assets) && !mkdir($assets, 0775)) {
        throw new RuntimeException('Unable to create public/assets.');
    }
    /**
     * Repair one asset path and its children, skipping symlinks.
     *
     * @param string $path Asset file or directory to inspect.
     * @throws RuntimeException If ownership or permissions cannot be inspected or changed.
     */
    $repair = static function (string $path) use (&$repair, $user): void {
        if (is_link($path)) {
            return;
        }
        $stat = lstat($path);
        if ($stat === false) {
            throw new RuntimeException('Unable to inspect asset permissions: ' . $path);
        }
        if ($stat['uid'] !== $user['uid'] && !chown($path, $user['uid'])) {
            throw new RuntimeException('Unable to set asset ownership: ' . $path);
        }
        $directory = is_dir($path);
        $permissions = $stat['mode'] & 07777;
        $required = $directory ? 0700 : 0600;
        if (($permissions & $required) !== $required && !chmod($path, $permissions | $required)) {
            throw new RuntimeException('Unable to set asset permissions: ' . $path);
        }
        if ($directory) {
            foreach (scandir($path) as $entry) {
                if ($entry !== '.' && $entry !== '..') {
                    $repair($path . '/' . $entry);
                }
            }
        }
    };
    $repair($assets);
};

$module = json_decode(file_get_contents($moduleManifest), true, 512, JSON_THROW_ON_ERROR);
$moduleName = $module['name'] ?? null;
if (!is_string($moduleName) || !preg_match('/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i', $moduleName)) {
    throw new RuntimeException('The module composer.json must contain a valid package name.');
}

$syncResources = static function () use ($root, $moduleRoot, $moduleName, $module): void {
    if (empty($module['extra']['expose'])) {
        return;
    }

    $installedFile = $root . '/vendor/composer/installed.php';
    if (!is_file($installedFile)) {
        throw new RuntimeException('Unable to read the installed Composer packages.');
    }
    $installed = require $installedFile;
    $installedPath = $installed['versions'][$moduleName]['install_path'] ?? null;
    $installedParent = $installedPath === null ? false : realpath(dirname($installedPath));
    $realRoot = realpath($root);
    if ($installedParent === false || $realRoot === false
        || !str_starts_with($installedParent . '/', $realRoot . '/')
        || realpath($installedPath) !== realpath($moduleRoot)) {
        throw new RuntimeException('Unable to determine the installed path of the local module.');
    }

    $relativePath = substr($installedParent . '/' . basename($installedPath), strlen($realRoot) + 1);
    $rootComposer = json_decode(file_get_contents($root . '/composer.json'), true, 512, JSON_THROW_ON_ERROR);
    $resourcesDir = $rootComposer['extra']['resources-dir'] ?? '_resources';
    if (!is_string($resourcesDir) || !preg_match('/^[_\-a-z0-9]+$/i', $resourcesDir)) {
        throw new RuntimeException('Invalid Silverstripe resources directory.');
    }
    $publicRoot = $realRoot . '/public/' . $resourcesDir;
    // Vendor Plugin resolves the package symlink before stripping the project root.
    $wrongRoot = $publicRoot . '/' . trim(substr(realpath($moduleRoot), strlen($realRoot)), '/\\');
    $folders = $module['extra']['expose'];
    if (!is_array($folders)) {
        throw new RuntimeException('The module extra.expose setting must be an array.');
    }
    $normalizePath = static function (string $path): string {
        $parts = [];
        foreach (explode('/', $path) as $part) {
            if ($part === '..') {
                array_pop($parts);
            } elseif ($part !== '' && $part !== '.') {
                $parts[] = $part;
            }
        }
        return '/' . implode('/', $parts);
    };
    foreach ($folders as $folder) {
        if (!is_string($folder) || $folder === '' || str_contains($folder, '.')
            || $folder[0] === '/' || $folder[0] === '\\') {
            throw new RuntimeException('Invalid module resource folder.');
        }
        $source = $moduleRoot . '/' . $folder;
        $target = $publicRoot . '/' . $relativePath . '/' . $folder;
        $wrongTarget = $wrongRoot . '/' . $folder;
        $sourceRealPath = realpath($source);
        $matchesSource = static function (string $link) use ($source, $sourceRealPath, $normalizePath): bool {
            if (!is_link($link)) {
                return false;
            }
            if ($sourceRealPath !== false) {
                return realpath($link) === $sourceRealPath;
            }
            $linkTarget = readlink($link);
            $parent = realpath(dirname($link));
            if ($linkTarget === false || $parent === false) {
                return false;
            }
            $absoluteTarget = str_starts_with($linkTarget, '/') ? $linkTarget : $parent . '/' . $linkTarget;
            return $normalizePath($absoluteTarget) === $normalizePath($source);
        };

        if (is_link($target) || file_exists($target)) {
            if (!$matchesSource($target)) {
                throw new RuntimeException('Cannot expose module resources: path already exists: ' . $target);
            }
        } else {
            $parent = dirname($target);
            if (!is_dir($parent) && !mkdir($parent, 0777, true) && !is_dir($parent)) {
                throw new RuntimeException('Unable to create resource directory: ' . $parent);
            }
            if (!symlink($source, $target)) {
                throw new RuntimeException('Unable to expose module resources: ' . $target);
            }
        }

        if ($wrongTarget !== $target && $matchesSource($wrongTarget) && !unlink($wrongTarget)) {
            throw new RuntimeException('Unable to remove incorrect module resource link: ' . $wrongTarget);
        }
    }
};

if ($isInstalled && $action === 'ensure') {
    $syncResources();
    $syncApp();
    exit(0);
}

$baseComposer = $root . '/.ssdev-base-composer.json';
if (!$isInstalled && is_file($marker)) {
    throw new RuntimeException('The initialized module instance is incomplete; restore its missing files, or use ssdev down -v to reset it explicitly.');
}
if (!$isInstalled) {
    // Never delete an unrelated file, directory, or symlink at dev-app during recovery.
    if (is_link($appLink) || file_exists($appLink)) {
        $owner = is_file($appOwner) && !is_link($appOwner) ? file_get_contents($appOwner) : false;
        if (!is_link($appLink) || $owner === false || readlink($appLink) !== $owner) {
            throw new RuntimeException('Cannot initialize: /var/www/html/dev-app exists and is not owned by ssdev.');
        }
    }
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

$base = json_decode(file_get_contents($baseComposer), false, 512, JSON_THROW_ON_ERROR);
$base = $makeRootComposer($base, $moduleName, (array) $payload['moduleDeps']);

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
$syncResources();
if (!$isInstalled) {
    $prepareAssets();
}
if (file_put_contents($marker, "initialized\n", LOCK_EX) === false) {
    throw new RuntimeException('Unable to write the initialization marker.');
}
$syncApp();
