<?php

namespace Ssdev;

use FilesystemIterator;
use JsonException;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use RuntimeException;
use stdClass;
use Throwable;

/**
 * Provision or update the module-mode Silverstripe instance inside the host container.
 *
 * The payload contains the action, recipe, module dependencies, and optional
 * development app path; it is provided in-process or as the base64-encoded
 * first CLI argument. The managed
 * instance and its completion marker live in the persistent runtime volume; the
 * module repository is mounted separately and is not modified by this script.
 * An existing installation is reused for the "ensure" action, while "update"
 * regenerates the root Composer configuration and updates its dependencies.
 */
final class ModuleProvisioning
{
    private $payload;
    private $root;
    private $marker;
    private $moduleManifest;
    private $moduleRoot;
    private $isInstalled;
    private $appTarget = null;
    private $module;
    private $moduleName;
    private $ignoreStdin;

    /**
     * Provision or update the managed instance from a decoded payload.
     *
     * @param array<string, mixed> $payload     Provisioning options.
     * @param bool                 $ignoreStdin Whether child commands receive EOF instead of STDIN.
     * @return void
     * @throws RuntimeException If provisioning cannot be completed.
     */
    public static function provision(array $payload, bool $ignoreStdin = false): void
    {
        (new self($payload, $ignoreStdin))->run();
    }

    /**
     * Decode the CLI payload argument and start module provisioning.
     *
     * @return void
     * @throws JsonException If the payload is not valid JSON.
     * @throws RuntimeException If provisioning cannot be completed.
     */
    public static function provisionModule(): void
    {
        global $argv;
        $payload = (array) json_decode(base64_decode($argv[1] ?? ''), false, 512, JSON_THROW_ON_ERROR);
        self::provision($payload);
    }

    /**
     * Create a provisioning runner from the decoded payload.
     *
     * @param array<string, mixed> $payload     Provisioning options.
     * @param bool                 $ignoreStdin Whether child commands receive EOF instead of STDIN.
     */
    private function __construct(array $payload, bool $ignoreStdin = false)
    {
        $this->payload = $payload;
        $this->ignoreStdin = $ignoreStdin;
        $this->root = $payload['root'] ?? '/var/www/html';
        $this->marker = $this->root . '/.ssdev-initialized';
        $this->moduleManifest = $payload['moduleManifest'] ?? '/workspace/module/composer.json';
        $this->moduleRoot = dirname($this->moduleManifest);
        $root = $this->root;
        $marker = $this->marker;
        $this->isInstalled = is_file($marker)
            && is_file($root . '/composer.json')
            && is_file($root . '/vendor/autoload.php');
    }

    /**
     * Execute the provisioning steps for the requested action.
     *
     * @return void
     * @throws RuntimeException If a provisioning step fails.
     */
    private function run(): void
    {
        // Building a configuration string does not touch shared instance state.
        if ($this->payload['action'] === 'build-config') {
            $this->runLocked();
            return;
        }
        $lockPath = $this->root . '/.ssdev-provision.lock';
        $lock = @fopen($lockPath, 'c');
        if ($lock === false) {
            $lock = @fopen($lockPath, 'r');
        }
        if ($lock === false) {
            throw new RuntimeException('Unable to open the module provisioning lock.');
        }
        if (!flock($lock, LOCK_EX)) {
            fclose($lock);
            throw new RuntimeException('Unable to acquire the module provisioning lock.');
        }
        try {
            $root = $this->root;
            $marker = $this->marker;
            $this->isInstalled = is_file($marker)
                && is_file($root . '/composer.json')
                && is_file($root . '/vendor/autoload.php');
            $this->runLocked();
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /**
     * Execute one provisioning operation while the shared lock is held.
     *
     * @return void
     * @throws RuntimeException If a provisioning step fails.
     */
    private function runLocked(): void
    {
        $root = $this->root;
        $isInstalled = $this->isInstalled;
        $action = $this->payload['action'];
        if ($action === 'prepare-agent') {
            $this->prepareAgentVolume();
            return;
        }
        if ($action === 'build-config') {
            $this->buildConfig();
            return;
        }
        if (!empty($this->payload['agent'])) {
            $this->agentResources();
        }
        if (!empty($this->payload['requireInitialized'])) {
            $requiredFiles = [
                '.ssdev-initialized',
                '.ssdev-base-composer.json',
                'composer.json',
                'vendor/autoload.php',
            ];
            $missing = array_values(array_filter($requiredFiles, function (string $file) use ($root): bool {
                return !is_file($root . '/' . $file);
            }));
            if ($missing !== []) {
                throw new RuntimeException(
                    'The Silverstripe instance is not initialized (missing ' . implode(', ', $missing) . ').'
                );
            }
        }

        // Resolve the source before touching the managed volume, including on retries.
        $this->resolveAppTarget();
        $this->loadModule();

        if ($isInstalled && $action === 'ensure') {
            $this->ensureInstalled();
            return;
        }

        $this->prepareInstallation();
        if (!empty($this->payload['agent'])) {
            $this->agentResources();
        }
        $this->updateDependencies();
        $this->runCommand(['composer', 'vendor-expose', 'symlink'], $this->root);
        $this->syncResources();
        if (!$isInstalled) {
            $this->prepareAssets();
        }
        $this->writeInitializationMarker();
        if (empty($this->payload['preserveModuleApp'])) {
            $this->syncApp();
        }
        if (!empty($this->payload['agent']) && (!$isInstalled || $action === 'update')) {
            $this->prepareUpdatedAgentFiles();
        }
    }

    /**
     * Make the managed instance writable by the non-root agent and webserver group.
     *
     * ssdev invokes this provisioning script as root so it can prepare paths
     * owned by www-data or another user. The agent joins GID 33 through its
     * Compose service. Setgid directories keep newly created files in that group.
     * Symlinks are deliberately not followed.
     *
     * @return void
     * @throws RuntimeException If the instance or its permissions cannot be prepared.
     */
    private function prepareAgentVolume(): void
    {
        if (!is_dir($this->root)) {
            throw new RuntimeException('The managed Silverstripe instance is missing.');
        }
        $this->prepareAgentPaths($this->agentPaths());
    }

    /**
     * Prepare Composer-generated files without changing unrelated user assets.
     *
     * @return void
     * @throws RuntimeException If an owned path cannot be prepared.
     */
    private function prepareUpdatedAgentFiles(): void
    {
        $this->prepareAgentPaths($this->agentPaths());
    }

    /**
     * List only paths the non-root agent needs to manage or replace.
     *
     * @return list<string> Managed Composer, vendor, and Silverstripe resource paths.
     */
    private function agentPaths(): array
    {
        $root = $this->root;
        $resources = $this->agentResources();
        $paths = [
            $root,
            $root . '/composer.json',
            $root . '/composer.lock',
            $root . '/.ssdev-initialized',
            $root . '/.ssdev-base-composer.json',
            $root . '/.ssdev-dev-app',
            $root . '/.ssdev-composer-candidate.json',
            $root . '/.ssdev-composer-candidate.lock',
            $root . '/.ssdev-provision.lock',
        ];
        $vendor = $root . '/vendor';
        if (is_dir($vendor) && !is_link($vendor)) {
            $paths[] = $vendor;
            $iterator = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator($vendor, FilesystemIterator::SKIP_DOTS),
                RecursiveIteratorIterator::SELF_FIRST
            );
            foreach ($iterator as $path => $info) {
                if (!$info->isLink()) {
                    $paths[] = $path;
                }
            }
        }
        if ($resources !== null && is_dir($resources) && !is_link($resources)) {
            $paths[] = $resources;
            $iterator = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator($resources, FilesystemIterator::SKIP_DOTS),
                RecursiveIteratorIterator::SELF_FIRST
            );
            foreach ($iterator as $path => $info) {
                if (!$info->isLink()) {
                    $paths[] = $path;
                }
            }
        }
        return array_values(array_unique($paths));
    }

    /**
     * Return the resource path after validating agent filesystem boundaries.
     *
     * @return string|null Null before the managed Composer configuration exists.
     * @throws RuntimeException If resources overlap assets or public is a symlink.
     */
    private function agentResources(): ?string
    {
        $root = $this->root;
        if (!is_file($root . '/composer.json')) {
            return null;
        }
        $public = $root . '/public';
        if (is_link($public)) {
            throw new RuntimeException('Cannot prepare agent resources: public is a symlink.');
        }
        $resourcesDir = $this->resourcesDir();
        $resources = $public . '/' . $resourcesDir;
        $resourcesRealPath = realpath($resources);
        $assetsRealPath = realpath($public . '/assets');
        if (strcasecmp($resourcesDir, 'assets') === 0
            || ($resourcesRealPath !== false && $resourcesRealPath === $assetsRealPath)) {
            throw new RuntimeException('Cannot prepare agent resources in public/assets.');
        }
        return $resources;
    }

    /**
     * Prepare managed paths for the agent without requiring group membership.
     *
     * Root provisioning can assign GID 33 to paths owned by www-data or another
     * user. Non-root direct invocations can only prepare paths they own or can
     * already write through GID 33; the agent uses the same host UID on Linux.
     * Other files fail rather than silently leaving the agent unable to update them.
     *
     * @param list<string> $paths Paths to prepare.
     * @return void
     * @throws RuntimeException If a path cannot be prepared.
     */
    private function prepareAgentPaths(array $paths): void
    {
        $currentUser = function_exists('posix_geteuid') ? posix_geteuid() : null;
        foreach ($paths as $path) {
            if (is_link($path) || !file_exists($path)) {
                continue;
            }
            $stat = lstat($path);
            if ($stat === false) {
                throw new RuntimeException('Unable to inspect permissions for ' . $path);
            }
            $directory = is_dir($path);
            $permissions = $stat['mode'] & 07777;
            // A sticky managed root prevents the agent from replacing Composer
            // metadata owned by the webserver user. It is not needed for this
            // private runtime volume; clear it only for agent preparation.
            if ($path === $this->root && $directory && ($permissions & 01000)) {
                $mode = $permissions & 06777;
                if (!@chmod($path, $mode)) {
                    throw new RuntimeException('Unable to prepare the managed agent root.');
                }
                $permissions = $mode;
            }
            $groupRequired = $directory ? 02070 : 0060;
            $owner = $currentUser !== null && $currentUser !== 0 && $stat['uid'] === $currentUser;
            if (!$owner && $stat['gid'] === 33 && ($permissions & $groupRequired) === $groupRequired) {
                continue;
            }
            if ($owner) {
                $ownerRequired = $directory ? 0700 : 0600;
                $mode = $permissions | $ownerRequired;
                if ($stat['gid'] === 33) {
                    $mode |= $directory ? 0070 : 0060;
                }
                if ($mode !== $permissions && !@chmod($path, $mode)) {
                    throw new RuntimeException('Unable to prepare permissions for ' . $path);
                }
                continue;
            }
            if ($currentUser !== null && $currentUser !== 0) {
                throw new RuntimeException('Unable to prepare agent permissions for another user\'s path: ' . $path);
            }
            if ($stat['gid'] !== 33 && !@chgrp($path, 33)) {
                throw new RuntimeException('Unable to assign the agent group to ' . $path);
            }
            $mode = $permissions | $groupRequired;
            if ($mode !== $permissions && !@chmod($path, $mode)) {
                throw new RuntimeException('Unable to prepare permissions for ' . $path);
            }
        }
    }

    /**
     * Run a command with inherited standard streams and without a shell.
     *
     * @param list<string> $command          Executable and its arguments.
     * @param string|null  $workingDirectory Working directory for the process.
     * @return void
     * @throws RuntimeException If the process cannot start or exits unsuccessfully.
     */
    private function runCommand(array $command, ?string $workingDirectory = null): void
    {
        $stdin = $this->ignoreStdin ? ['file', '/dev/null', 'r'] : STDIN;
        $process = proc_open($command, [0 => $stdin, 1 => STDOUT, 2 => STDERR], $pipes, $workingDirectory);
        if (!is_resource($process)) {
            throw new RuntimeException('Unable to start: ' . implode(' ', $command));
        }
        $exitCode = proc_close($process);
        if ($exitCode !== 0) {
            throw new RuntimeException('Command failed with exit code ' . $exitCode . ': ' . implode(' ', $command));
        }
    }

    /**
     * Intersect two Composer constraints, preserving OR groups in both expressions.
     *
     * Composer gives AND higher precedence than OR and does not support grouping
     * parentheses, so distribute each alternative across the other expression.
     * Composer still parses and resolves the resulting constraints.
     *
     * @param string $left  Recipe requirement.
     * @param string $right Additional development requirement.
     * @return string Composer constraint representing both requirements.
     */
    private function intersectConstraints(string $left, string $right): string
    {
        $alternatives = [];
        foreach (preg_split('/\s*\|\|?\s*/', trim($left)) as $leftGroup) {
            foreach (preg_split('/\s*\|\|?\s*/', trim($right)) as $rightGroup) {
                $alternatives[] = $leftGroup . ', ' . $rightGroup;
            }
        }
        return implode(' || ', $alternatives);
    }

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
     * @param stdClass              $base       Original recipe Composer configuration.
     * @param string                $moduleName Composer package name of the local module.
     * @param array<string, string> $moduleDeps Additional development requirements.
     * @return stdClass The generated root Composer configuration.
     * @throws RuntimeException If the recipe configuration conflicts with the module.
     */
    private function makeRootComposer(stdClass $base, string $moduleName, array $moduleDeps): stdClass
    {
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
                $base->{'require-dev'}->$name = $this->intersectConstraints($base->{'require-dev'}->$name, $constraint);
            } else {
                $base->{'require-dev'}->$name = $constraint;
            }
        }
        return $base;
    }

    /**
     * Synchronize the optional development-app symlink in the runtime volume.
     *
     * The ownership record identifies the link ssdev may update or remove. Files,
     * directories, and symlinks not matching that record are never replaced.
     *
     * @return void
     * @throws RuntimeException If a conflict or filesystem operation prevents synchronization.
     */
    private function syncApp(): void
    {
        $root = $this->root;
        $appTarget = $this->appTarget;
        $appLink = $root . '/dev-app';
        $appOwner = $root . '/.ssdev-dev-app';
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
            $this->prepareLink();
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
        $this->prepareLink();
    }

    /**
     * Adjust the managed symlink's ownership when required by Linux link protection.
     *
     * @return void
     * @throws RuntimeException If the link cannot be inspected or its ownership changed.
     */
    private function prepareLink(): void
    {
        $root = $this->root;
        $appLink = $root . '/dev-app';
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
    }

    /**
     * Remove an incomplete installation path recursively without following symlinks.
     *
     * @param string $path File, directory, or symlink inside the runtime volume.
     * @return void
     * @throws RuntimeException If a path cannot be removed.
     */
    private function removePath(string $path): void
    {
        if (is_link($path) || !is_dir($path)) {
            if (!unlink($path)) {
                throw new RuntimeException('Unable to remove incomplete installation path: ' . $path);
            }
            return;
        }
        foreach (scandir($path) as $entry) {
            if ($entry !== '.' && $entry !== '..') {
                $this->removePath($path . '/' . $entry);
            }
        }
        if (!rmdir($path)) {
            throw new RuntimeException('Unable to remove incomplete installation directory: ' . $path);
        }
    }

    /**
     * Prepare the managed asset tree for the configured Apache worker.
     *
     * Repairs ownership and owner permissions when the necessary POSIX functions
     * and privileges are available. Existing asset symlinks are not followed.
     *
     * @return void
     * @throws RuntimeException If the user cannot be resolved or assets cannot be prepared.
     */
    private function prepareAssets(): void
    {
        $root = $this->root;
        // The default Apache image runs normal host processes as www-data.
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
        $this->repairAssetPermissions($assets, $user);
    }

    /**
     * Repair one asset path and its children, skipping symlinks.
     *
     * @param string $path Asset file or directory to inspect.
     * @param array  $user Apache user account.
     * @return void
     * @throws RuntimeException If ownership or permissions cannot be inspected or changed.
     */
    private function repairAssetPermissions(string $path, array $user): void
    {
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
                    $this->repairAssetPermissions($path . '/' . $entry, $user);
                }
            }
        }
    }

    /**
     * Read and validate the managed root's Silverstripe resources directory.
     *
     * @return string
     * @throws RuntimeException If the configured directory is invalid.
     */
    private function resourcesDir(): string
    {
        $rootComposer = json_decode(file_get_contents($this->root . '/composer.json'), true, 512, JSON_THROW_ON_ERROR);
        $resourcesDir = $rootComposer['extra']['resources-dir'] ?? '_resources';
        if (!is_string($resourcesDir) || !preg_match('/^[_\-a-z0-9]+$/i', $resourcesDir)) {
            throw new RuntimeException('Invalid Silverstripe resources directory.');
        }
        return $resourcesDir;
    }

    /**
     * Expose the module's configured resources in the managed instance.
     *
     * @return void
     * @throws RuntimeException If resource paths or installed packages are invalid.
     */
    private function syncResources(): void
    {
        $root = $this->root;
        $moduleRoot = $this->moduleRoot;
        $moduleName = $this->moduleName;
        $module = $this->module;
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
        $publicRoot = $realRoot . '/public/' . $this->resourcesDir();
        // Vendor Plugin resolves the package symlink before stripping the project root.
        $wrongRoot = $publicRoot . '/' . trim(substr(realpath($moduleRoot), strlen($realRoot)), '/\\');
        $folders = $module['extra']['expose'];
        if (!is_array($folders)) {
            throw new RuntimeException('The module extra.expose setting must be an array.');
        }
        foreach ($folders as $folder) {
            if (!is_string($folder) || $folder === '' || str_contains($folder, '.')
                || $folder[0] === '/' || $folder[0] === '\\') {
                throw new RuntimeException('Invalid module resource folder.');
            }
            $source = $moduleRoot . '/' . $folder;
            $target = $publicRoot . '/' . $relativePath . '/' . $folder;
            $wrongTarget = $wrongRoot . '/' . $folder;
            $sourceRealPath = realpath($source);

            if (is_link($target) || file_exists($target)) {
                if (!$this->linkMatchesSource($target, $source, $sourceRealPath)) {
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

            if ($wrongTarget !== $target && $this->linkMatchesSource($wrongTarget, $source, $sourceRealPath) && !unlink($wrongTarget)) {
                throw new RuntimeException('Unable to remove incorrect module resource link: ' . $wrongTarget);
            }
        }
    }

    /**
     * Normalize a slash-separated path without accessing the filesystem.
     *
     * @param string $path Path to normalize.
     * @return string Normalized absolute path.
     */
    private function normalizePath(string $path): string
    {
        $parts = [];
        foreach (explode('/', $path) as $part) {
            if ($part === '..') {
                array_pop($parts);
            } elseif ($part !== '' && $part !== '.') {
                $parts[] = $part;
            }
        }
        return '/' . implode('/', $parts);
    }

    /**
     * Check whether a symlink resolves to the expected module source.
     *
     * @param string       $link           Link to inspect.
     * @param string       $source         Expected source path.
     * @param string|false $sourceRealPath Real source path, or false when unavailable.
     * @return bool Whether the link matches the source.
     */
    private function linkMatchesSource(string $link, string $source, $sourceRealPath): bool
    {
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
        return $this->normalizePath($absoluteTarget) === $this->normalizePath($source);
    }

    /**
     * Print the generated root Composer configuration.
     *
     * @return void
     * @throws RuntimeException If the configuration cannot be generated.
     */
    private function buildConfig(): void
    {
        $payload = $this->payload;
        $configuration = $this->makeRootComposer($payload['base'], $payload['moduleName'], (array) $payload['moduleDeps']);
        echo json_encode($configuration, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    }

    /**
     * Resolve and validate the optional development-app target.
     *
     * @return void
     * @throws RuntimeException If the development-app path is invalid.
     */
    private function resolveAppTarget(): void
    {
        $payload = $this->payload;
        $moduleRoot = $this->moduleRoot;
        $appPath = $payload['moduleApp'] ?? null;
        $this->appTarget = null;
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
            $this->appTarget = $moduleRoot . substr($realApp, strlen($realModuleRoot));
        }
    }

    /**
     * Load the local module manifest and its package name.
     *
     * @return void
     * @throws RuntimeException If the module manifest is invalid.
     */
    private function loadModule(): void
    {
        $module = json_decode(file_get_contents($this->moduleManifest), true, 512, JSON_THROW_ON_ERROR);
        $moduleName = $module['name'] ?? null;
        if (!is_string($moduleName) || !preg_match('/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i', $moduleName)) {
            throw new RuntimeException('The module composer.json must contain a valid package name.');
        }
        $this->module = $module;
        $this->moduleName = $moduleName;
    }

    /**
     * Synchronize an existing installation without reinstalling it.
     *
     * @return void
     * @throws RuntimeException If the existing installation cannot be synchronized.
     */
    private function ensureInstalled(): void
    {
        $this->syncResources();
        if (empty($this->payload['preserveModuleApp'])) {
            $this->syncApp();
        }
    }

    /**
     * Prepare a clean runtime volume and create the base project.
     *
     * @return void
     * @throws RuntimeException If the installation cannot be prepared.
     */
    private function prepareInstallation(): void
    {
        $payload = $this->payload;
        $root = $this->root;
        $marker = $this->marker;
        $isInstalled = $this->isInstalled;
        $baseComposer = $root . '/.ssdev-base-composer.json';
        $appLink = $root . '/dev-app';
        $appOwner = $root . '/.ssdev-dev-app';
        $preserveApp = !empty($payload['preserveModuleApp'])
            && (is_link($appLink) || file_exists($appOwner));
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
                if ($entry !== '.' && $entry !== '..' && $entry !== '.ssdev-provision.lock'
                    && !($preserveApp && ($entry === 'dev-app' || $entry === '.ssdev-dev-app'))) {
                    $this->removePath($root . '/' . $entry);
                }
            }
            $recipe = $payload['recipe'];
            $temporary = $root . '/.ssdev-create-project-' . bin2hex(random_bytes(8));
            if (!mkdir($temporary, 0700)) {
                throw new RuntimeException('Unable to create a temporary project directory.');
            }
            // Composer cannot use `.` as its target: it tries to remove that directory.
            // Create a named child so the active lock remains untouched in the root.
            $project = $temporary . '/project';
            $this->runCommand(['composer', 'create-project', '--no-install', '--no-interaction', $recipe, 'project'], $temporary);
            foreach (scandir($project) as $entry) {
                if ($entry === '.' || $entry === '..') {
                    continue;
                }
                $source = $project . '/' . $entry;
                if ($entry === '.ssdev-provision.lock') {
                    $this->removePath($source);
                    continue;
                }
                if ($preserveApp && ($entry === 'dev-app' || $entry === '.ssdev-dev-app')) {
                    $this->removePath($source);
                    continue;
                }
                if (!rename($source, $root . '/' . $entry)) {
                    throw new RuntimeException('Unable to move the initialized project into the managed volume.');
                }
            }
            if (!rmdir($project) || !rmdir($temporary)) {
                throw new RuntimeException('Unable to remove the temporary project directory.');
            }
            if (!is_file($root . '/composer.json') || !copy($root . '/composer.json', $baseComposer)) {
                throw new RuntimeException('Unable to retain the recipe composer.json.');
            }
        } elseif (!is_file($baseComposer)) {
            throw new RuntimeException('The saved base recipe composer.json is missing; use ssdev down -v to reset module mode.');
        }
    }

    /**
     * Generate the root Composer configuration and update dependencies.
     *
     * @return void
     * @throws RuntimeException If dependencies cannot be updated.
     */
    private function updateDependencies(): void
    {
        $payload = $this->payload;
        $root = $this->root;
        $baseComposer = $root . '/.ssdev-base-composer.json';
        $base = json_decode(file_get_contents($baseComposer), false, 512, JSON_THROW_ON_ERROR);
        $base = $this->makeRootComposer($base, $this->moduleName, (array) $payload['moduleDeps']);

        $candidate = $root . '/.ssdev-composer-candidate.json';
        $candidateLock = $root . '/.ssdev-composer-candidate.lock';
        $candidateJson = json_encode($base, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR) . "\n";
        if (file_put_contents($candidate, $candidateJson, LOCK_EX) === false) {
            throw new RuntimeException('Unable to write the generated composer.json.');
        }

        $previousComposer = getenv('COMPOSER');
        putenv('COMPOSER=' . basename($candidate));
        try {
            $this->runCommand(['composer', 'update', '--no-interaction'], $root);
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
    }

    /**
     * Record that the managed instance has been initialized.
     *
     * @return void
     * @throws RuntimeException If the initialization marker cannot be written.
     */
    private function writeInitializationMarker(): void
    {
        $marker = $this->marker;
        if (file_put_contents($marker, "initialized\n", LOCK_EX) === false) {
            throw new RuntimeException('Unable to write the initialization marker.');
        }
    }
}

// The class file also serves as the directly executed agent helper.
if (($_SERVER['SCRIPT_FILENAME'] ?? '') !== '' && realpath($_SERVER['SCRIPT_FILENAME']) === realpath(__FILE__)) {
    ModuleProvisioning::provisionModule();
}
