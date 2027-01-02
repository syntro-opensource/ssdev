<?php

namespace Ssdev;

use RuntimeException;
use Throwable;

/**
 * Copy a staged user configuration tree into an agent's native home directory.
 *
 * The copy is internal to the agent entrypoint; it validates the source and
 * destination, rejects protected locations and persistent mounts, preserves
 * internal relative symlink chains, and installs the copy atomically.
 */
final class AgentConfigCopy
{
    /** Native configuration directory per agent, relative to the container home. */
    public const NATIVE_DIRECTORIES = [
        'pi' => '.pi/agent',
        'copilot' => '.copilot',
        'opencode' => '.config/opencode',
    ];

    /**
     * Copy one selected host tree into an agent's fresh native configuration directory.
     *
     * @param string               $agent   pi, copilot, or opencode.
     * @param string               $source  Staged read-only source directory.
     * @param string               $home    Writable container home directory.
     * @param array<string, mixed> $options Optional environment, working directory, mountpoint, and unlink callback.
     * @return string Installed native destination.
     */
    public static function copyUserConfig(string $agent, string $source, string $home, array $options = []): string
    {
        if (!array_key_exists($agent, self::NATIVE_DIRECTORIES)) {
            throw new RuntimeException('unknown coding agent: ' . $agent);
        }
        if (!self::isAbsolute($source) || !self::isAbsolute($home)) {
            throw new RuntimeException('source and home must be absolute paths');
        }
        $environment = $options['env'] ?? self::currentEnvironment();
        if (!is_array($environment)) {
            $environment = [];
        }
        $cwd = $options['cwd'] ?? (getcwd() ?: '/');
        if (!is_string($cwd) || $cwd === '') {
            $cwd = '/';
        }
        $mountpoint = $options['mountpoint'] ?? '/usr/bin/mountpoint';
        if (!is_string($mountpoint) || $mountpoint === '') {
            $mountpoint = '/usr/bin/mountpoint';
        }
        $unlink = $options['unlink'] ?? null;
        if (!is_callable($unlink)) {
            $unlink = static fn (string $path): bool => @unlink($path);
        }

        $sourceStat = @lstat($source);
        if ($sourceStat === false) {
            throw new RuntimeException(
                'cannot access selected configuration ' . $source . ': ' . self::statErrorCode($source)
            );
        }
        if (self::isSymbolicLink($sourceStat) || !self::isDirectoryStat($sourceStat)) {
            throw new RuntimeException('selected configuration is not a real directory: ' . $source);
        }
        $sourceRoot = @realpath($source);
        if ($sourceRoot === false) {
            throw new RuntimeException(
                'cannot access selected configuration ' . $source . ': ' . self::statErrorCode($source)
            );
        }
        if ($sourceRoot === '/') {
            throw new RuntimeException('refusing to use the filesystem root as agent configuration');
        }
        if (!is_readable($sourceRoot)) {
            throw new RuntimeException("EACCES: permission denied, access '" . $sourceRoot . "'");
        }
        if (@scandir($sourceRoot) === false) {
            throw new RuntimeException("EACCES: permission denied, scandir '" . $sourceRoot . "'");
        }
        $homeRoot = @realpath($home);
        if ($homeRoot === false) {
            throw new RuntimeException('cannot access home directory ' . $home . ': ENOENT');
        }
        if ($homeRoot === '/') {
            throw new RuntimeException('refusing to use the filesystem root as HOME');
        }
        $destination = self::joinPath($homeRoot, self::NATIVE_DIRECTORIES[$agent]);
        self::assertNoSymlinkComponents($destination, $homeRoot);
        $canonicalDestination = self::canonical($destination);
        $protectedRoots = array_values(array_filter([
            $sourceRoot,
            $cwd,
            $environment['SSDEV_PROJECT_DIR'] ?? null,
            $environment['SSDEV_APP_DIR'] ?? null,
            $environment['SSDEV_VENDOR_DIR'] ?? null,
            $environment['SSDEV_BIN_DIR'] ?? null,
            '/var/run/docker.sock',
        ], static fn ($value): bool => is_string($value) && $value !== ''));
        foreach ($protectedRoots as $protectedRoot) {
            $canonicalRoot = self::canonical($protectedRoot);
            if (self::isInside($canonicalDestination, $canonicalRoot)
                || self::isInside($canonicalRoot, $canonicalDestination)
            ) {
                throw new RuntimeException(
                    'refusing to write agent configuration inside or above ' . $protectedRoot
                );
            }
        }
        $parent = dirname($destination);
        self::assertNoPersistentMounts($destination, $mountpoint);
        self::ensureDirectory($parent, 0700);
        self::assertNoSymlinkComponents($destination, $homeRoot);
        $staging = self::createStagingDirectory($parent);
        try {
            self::warnAboutSpecialFiles($sourceRoot);
            try {
                self::copyTree($sourceRoot, $staging);
            } catch (Throwable $error) {
                throw new RuntimeException(
                    'could not copy ' . $sourceRoot . ' to ' . $destination . ': ' . $error->getMessage()
                );
            }
            self::makeWritable($staging);
            self::validateLinks($staging, '', $unlink);
            self::assertNoSymlinkComponents($destination, $homeRoot);
            self::installCopy($staging, $destination, $mountpoint);
        } finally {
            self::removeTree($staging);
        }
        return $destination;
    }

    /**
     * Report the POSIX-style error code for a failed path inspection.
     *
     * @param string $path Path that could not be inspected.
     * @return string Error code such as ENOENT, ENOTDIR, EACCES, ELOOP, ENAMETOOLONG, or EIO.
     */
    public static function statErrorCode(string $path): string
    {
        if (strlen($path) > 4096) {
            return 'ENAMETOOLONG';
        }
        foreach (explode('/', $path) as $component) {
            if (strlen($component) > 255) {
                return 'ENAMETOOLONG';
            }
        }
        $absolute = self::isAbsolute($path)
            ? $path
            : rtrim(getcwd() ?: '/', '/') . '/' . $path;
        $pending = array_values(array_filter(
            explode('/', $absolute),
            static fn (string $component): bool => $component !== ''
        ));
        $current = '/';
        $currentStat = @lstat($current);
        if ($currentStat === false || !self::isDirectoryStat($currentStat)) {
            return 'EIO';
        }
        $depth = 0;
        $lastStat = null;
        while ($pending !== []) {
            $component = array_shift($pending);
            if ($component === '.' || $component === '') {
                continue;
            }
            if ($component === '..') {
                if (!self::isDirectoryStat($currentStat)) {
                    return 'ENOTDIR';
                }
                $current = dirname($current);
                $currentStat = @lstat($current);
                if ($currentStat === false) {
                    return 'EIO';
                }
                continue;
            }
            if (!self::isDirectoryStat($currentStat)) {
                return 'ENOTDIR';
            }
            if (!is_executable($current)) {
                return 'EACCES';
            }
            $candidate = self::joinPath($current, $component);
            $stat = @lstat($candidate);
            if ($stat === false) {
                $entries = @scandir($current);
                if ($entries === false) {
                    return 'EACCES';
                }
                if (in_array($component, $entries, true)) {
                    return 'EIO';
                }
                return 'ENOENT';
            }
            if (self::isSymbolicLink($stat)) {
                $target = @readlink($candidate);
                if ($target === false) {
                    return 'EIO';
                }
                $depth++;
                if ($depth > 40) {
                    return 'ELOOP';
                }
                if (self::isAbsolute($target)) {
                    $current = '/';
                    $currentStat = @lstat($current);
                    if ($currentStat === false) {
                        return 'EIO';
                    }
                }
                $targetComponents = array_values(array_filter(
                    explode('/', $target),
                    static fn (string $part): bool => $part !== ''
                ));
                $pending = array_merge($targetComponents, $pending);
                continue;
            }
            $current = $candidate;
            $currentStat = $stat;
            $lastStat = $stat;
        }
        if (str_ends_with($path, '/') && $lastStat !== null && !self::isDirectoryStat($lastStat)) {
            return 'ENOTDIR';
        }
        return 'ENOENT';
    }

    /**
     * Resolve a relative symlink target one component at a time.
     *
     * @param list<string> $components Target components.
     * @param string       $current    Resolved parent directory.
     * @param string       $root       Canonical selected tree.
     * @param int          $depth      Recursion depth.
     * @return string Resolved target path.
     */
    private static function resolveComponents(array $components, string $current, string $root, int $depth): string
    {
        if ($depth > 40) {
            throw new RuntimeException('symlink chain is too deep or cyclic');
        }
        $resolved = $current;
        foreach ($components as $component) {
            self::assertDirectory($resolved);
            if ($component === '' || $component === '.') {
                continue;
            }
            if ($component === '..') {
                $resolved = dirname($resolved);
            } else {
                $candidate = self::joinPath($resolved, $component);
                $stat = self::lstatEntry($candidate);
                if ($stat === null) {
                    throw new RuntimeException('missing path component');
                }
                if (self::isSymbolicLink($stat)) {
                    $target = @readlink($candidate);
                    if ($target === false) {
                        throw new RuntimeException('cannot read symlink target');
                    }
                    if (self::isAbsolute($target)) {
                        throw new RuntimeException('absolute symlink target');
                    }
                    $resolved = self::resolveComponents(explode('/', $target), $resolved, $root, $depth + 1);
                } else {
                    $resolved = $candidate;
                }
            }
            if (!self::isInside($resolved, $root)) {
                throw new RuntimeException('target leaves the selected directory');
            }
        }
        return $resolved;
    }

    /**
     * Resolve a copied symlink without following an external target.
     *
     * @param string $link Copied symbolic link.
     * @param string $root Canonical copied tree.
     * @return string Existing target inside the copied tree.
     */
    private static function resolveLink(string $link, string $root): string
    {
        $target = @readlink($link);
        if ($target === false) {
            throw new RuntimeException('cannot read symlink target');
        }
        if (self::isAbsolute($target)) {
            throw new RuntimeException('absolute symlink target');
        }
        $resolved = self::resolveComponents(explode('/', $target), dirname($link), $root, 0);
        $stat = self::lstatEntry($resolved);
        if ($stat === null) {
            throw new RuntimeException('target does not exist');
        }
        if (self::isSymbolicLink($stat)) {
            throw new RuntimeException('unresolved symlink target');
        }
        if (self::isDirectoryStat($stat) && !is_executable($resolved)) {
            throw new RuntimeException('EACCES: permission denied, access ' . $resolved);
        }
        return $resolved;
    }

    /**
     * Remove unsupported links and special files from a copied tree.
     *
     * @param string                      $directory Directory to inspect.
     * @param string                      $root      Original configuration root.
     * @param callable(string): bool|null $unlink    Entry removal callback.
     * @return void
     */
    private static function validateLinks(string $directory, string $root = '', ?callable $unlink = null): void
    {
        if ($root === '') {
            $root = $directory;
        }
        if ($unlink === null) {
            $unlink = static fn (string $path): bool => @unlink($path);
        }
        $entries = @scandir($directory);
        if ($entries === false) {
            throw new RuntimeException('cannot read directory ' . $directory);
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $item = self::joinPath($directory, $entry);
            $stat = self::lstatEntry($item);
            if ($stat === null) {
                continue;
            }
            if (self::isSymbolicLink($stat)) {
                try {
                    self::resolveLink($item, $root);
                } catch (Throwable $error) {
                    $relative = self::relativePath($root, $item);
                    fwrite(
                        STDERR,
                        'ssdev: skipping unsupported symlink '
                        . $relative . ': ' . $error->getMessage() . "\n"
                    );
                    if (!$unlink($item)) {
                        throw new RuntimeException('could not remove unsupported symlink ' . $relative);
                    }
                }
            } elseif (self::isDirectoryStat($stat)) {
                self::validateLinks($item, $root, $unlink);
            } elseif (!self::isRegularFileStat($stat)) {
                $relative = self::relativePath($root, $item);
                fwrite(
                    STDERR,
                    'ssdev: skipping unsupported file ' . $relative . "\n"
                );
                if (!$unlink($item)) {
                    throw new RuntimeException('could not remove unsupported file ' . $relative);
                }
            }
        }
    }

    /**
     * Warn about special files that the recursive copy does not import.
     *
     * @param string $directory Source directory.
     * @param string $root      Original source root.
     * @return void
     */
    private static function warnAboutSpecialFiles(string $directory, string $root = ''): void
    {
        if ($root === '') {
            $root = $directory;
        }
        $entries = @scandir($directory);
        if ($entries === false) {
            throw new RuntimeException('cannot read directory ' . $directory);
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $item = self::joinPath($directory, $entry);
            $stat = self::lstatEntry($item);
            if ($stat === null) {
                continue;
            }
            if (self::isDirectoryStat($stat)) {
                self::warnAboutSpecialFiles($item, $root);
            } elseif (!self::isRegularFileStat($stat) && !self::isSymbolicLink($stat)) {
                fwrite(
                    STDERR,
                    'ssdev: skipping unsupported file ' . self::relativePath($root, $item) . "\n"
                );
            }
        }
    }

    /**
     * Make a copied tree writable by its container owner without removing execute bits.
     *
     * @param string $directory Copied directory.
     * @return void
     */
    private static function makeWritable(string $directory): void
    {
        $stat = self::lstatEntry($directory);
        if ($stat === null) {
            throw new RuntimeException('missing copied directory ' . $directory);
        }
        if (!@chmod($directory, ($stat['mode'] & 07777) | 0700)) {
            throw new RuntimeException('could not make directory writable ' . $directory);
        }
        $entries = @scandir($directory);
        if ($entries === false) {
            throw new RuntimeException('cannot read directory ' . $directory);
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $item = self::joinPath($directory, $entry);
            $entryStat = self::lstatEntry($item);
            if ($entryStat === null) {
                continue;
            }
            if (self::isSymbolicLink($entryStat)) {
                continue;
            }
            if (self::isDirectoryStat($entryStat)) {
                self::makeWritable($item);
            } elseif (self::isRegularFileStat($entryStat)) {
                if (!@chmod($item, ($entryStat['mode'] & 07777) | 0600)) {
                    throw new RuntimeException('could not make file writable ' . $item);
                }
            }
        }
    }

    /**
     * Recursively copy a source tree while preserving links and file modes.
     *
     * @param string $source      Source directory.
     * @param string $destination Destination directory.
     * @return void
     */
    private static function copyTree(string $source, string $destination): void
    {
        $entries = @scandir($source);
        if ($entries === false) {
            throw new RuntimeException('cannot read directory ' . $source);
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $sourceItem = self::joinPath($source, $entry);
            $destinationItem = self::joinPath($destination, $entry);
            $stat = self::lstatEntry($sourceItem);
            if ($stat === null) {
                throw new RuntimeException('missing source entry ' . $sourceItem);
            }
            if (self::isSymbolicLink($stat)) {
                $target = @readlink($sourceItem);
                if ($target === false) {
                    throw new RuntimeException('cannot read symlink ' . $sourceItem);
                }
                self::createSymlink($target, $destinationItem, $sourceItem);
            } elseif (self::isDirectoryStat($stat)) {
                if (!@mkdir($destinationItem, 0777)) {
                    throw new RuntimeException('cannot create directory ' . $destinationItem);
                }
                if (!@chmod($destinationItem, ($stat['mode'] & 07777) | 0700)) {
                    throw new RuntimeException('cannot set directory mode ' . $destinationItem);
                }
                self::copyTree($sourceItem, $destinationItem);
                @touch($destinationItem, $stat['mtime'], $stat['atime']);
            } elseif (self::isRegularFileStat($stat)) {
                if (!@copy($sourceItem, $destinationItem)) {
                    throw new RuntimeException('cannot copy file ' . $sourceItem);
                }
                @touch($destinationItem, $stat['mtime'], $stat['atime']);
                if (!@chmod($destinationItem, $stat['mode'] & 07777)) {
                    throw new RuntimeException('cannot set file mode ' . $destinationItem);
                }
            }
        }
    }

    /**
     * Copy one symbolic link, falling back when PHP validates target traversal.
     *
     * @param string $target      Link target.
     * @param string $destination Link destination.
     * @param string $sourceItem  Source link path for error messages.
     * @return void
     */
    private static function createSymlink(string $target, string $destination, string $sourceItem): void
    {
        if (@symlink($target, $destination)) {
            return;
        }
        // PHP symlink() rejects targets traversing existing non-directories; ln preserves them.
        $descriptors = [
            0 => ['file', '/dev/null', 'r'],
            1 => ['file', '/dev/null', 'w'],
            2 => ['file', '/dev/null', 'w'],
        ];
        $pipes = [];
        $process = @proc_open(['ln', '-s', '--', $target, $destination], $descriptors, $pipes);
        if (!is_resource($process) || proc_close($process) !== 0) {
            throw new RuntimeException('cannot copy symlink ' . $sourceItem);
        }
    }

    /**
     * Refuse a persistent mount point or failed mount inspection.
     *
     * @param string $directory  Destination directory.
     * @param string $mountpoint Mountpoint executable path.
     * @return void
     */
    private static function assertNotMountPoint(string $directory, string $mountpoint): void
    {
        if (!self::exists($directory)) {
            return;
        }
        $status = self::inspectMountPoint($directory, $mountpoint);
        if ($status === 0) {
            throw new RuntimeException('refusing to replace persistent mount point ' . $directory);
        }
        // Docker Desktop returns 32 for a non-mount point; status 1 is an error.
        if ($status !== 32) {
            throw new RuntimeException('could not inspect mount point ' . $directory . ': exit ' . $status);
        }
    }

    /**
     * Run the mountpoint probe for one directory.
     *
     * @param string $directory  Directory to inspect.
     * @param string $mountpoint Mountpoint executable path.
     * @return int Probe exit status.
     */
    private static function inspectMountPoint(string $directory, string $mountpoint): int
    {
        $descriptors = [
            0 => ['file', '/dev/null', 'r'],
            1 => ['file', '/dev/null', 'w'],
            2 => ['file', '/dev/null', 'w'],
        ];
        $pipes = [];
        $process = @proc_open([$mountpoint, '-q', $directory], $descriptors, $pipes);
        if (!is_resource($process)) {
            throw new RuntimeException('could not inspect mount point ' . $directory);
        }
        $status = proc_close($process);
        return $status;
    }

    /**
     * Inspect existing non-symlink entries below a destination before deletion.
     *
     * @param string $directory  Existing destination directory.
     * @param string $mountpoint Mountpoint executable path.
     * @return void
     */
    private static function assertNoNestedMountPoints(string $directory, string $mountpoint): void
    {
        $stat = self::lstatEntry($directory);
        if ($stat === null) {
            return;
        }
        if (self::isSymbolicLink($stat)) {
            return;
        }
        if (!self::isDirectoryStat($stat)) {
            self::assertNotMountPoint($directory, $mountpoint);
            return;
        }
        $entries = @scandir($directory);
        if ($entries === false) {
            throw new RuntimeException('cannot read directory ' . $directory);
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $item = self::joinPath($directory, $entry);
            $entryStat = self::lstatEntry($item);
            if ($entryStat === null) {
                continue;
            }
            if (self::isSymbolicLink($entryStat)) {
                continue;
            }
            self::assertNotMountPoint($item, $mountpoint);
            if (self::isDirectoryStat($entryStat)) {
                self::assertNoNestedMountPoints($item, $mountpoint);
            }
        }
    }

    /**
     * Check the destination, its ancestors, and nested entries before replacement.
     *
     * @param string $destination Final native directory.
     * @param string $mountpoint  Mountpoint executable path.
     * @return void
     */
    private static function assertNoPersistentMounts(string $destination, string $mountpoint): void
    {
        self::assertNotMountPoint($destination, $mountpoint);
        $root = '/';
        $current = dirname($destination);
        while ($current !== $root) {
            self::assertNotMountPoint($current, $mountpoint);
            $parent = dirname($current);
            if ($parent === $current) {
                break;
            }
            $current = $parent;
        }
        if (self::exists($destination)) {
            self::assertNoNestedMountPoints($destination, $mountpoint);
        }
    }

    /**
     * Install a prepared copy in the ephemeral container lifecycle.
     *
     * @param string $staging     Prepared destination directory.
     * @param string $destination Final native directory.
     * @param string $mountpoint  Mountpoint executable path.
     * @return void
     */
    private static function installCopy(string $staging, string $destination, string $mountpoint): void
    {
        self::assertNoPersistentMounts($destination, $mountpoint);
        self::removeTree($destination);
        if (!@rename($staging, $destination)) {
            throw new RuntimeException('could not install configuration copy at ' . $destination);
        }
    }

    /**
     * Check for symbolic links below an already canonical base directory.
     *
     * @param string $directory Path to inspect.
     * @param string $base      Canonical directory containing the path.
     * @return void
     */
    private static function assertNoSymlinkComponents(string $directory, string $base): void
    {
        $relative = self::relativePath($base, $directory);
        if ($relative === '..' || str_starts_with($relative, '../') || self::isAbsolute($relative)) {
            throw new RuntimeException('refusing to write outside ' . $base);
        }
        $current = $base;
        foreach (explode('/', $relative) as $part) {
            if ($part === '') {
                continue;
            }
            $current = self::joinPath($current, $part);
            $stat = self::lstatEntry($current);
            if ($stat === null) {
                return;
            }
            if (self::isSymbolicLink($stat)) {
                throw new RuntimeException('refusing to write through symlink ' . $current);
            }
        }
    }

    /**
     * Require an existing, traversable directory path component.
     *
     * @param string $value Path to inspect.
     * @return void
     */
    private static function assertDirectory(string $value): void
    {
        $stat = self::lstatEntry($value);
        if ($stat === null) {
            throw new RuntimeException('missing path component');
        }
        if (self::isSymbolicLink($stat)) {
            throw new RuntimeException('unresolved symlink component');
        }
        if (!self::isDirectoryStat($stat)) {
            throw new RuntimeException('non-directory path component');
        }
        if (!is_executable($value)) {
            throw new RuntimeException("EACCES: permission denied, access '" . $value . "'");
        }
    }

    /**
     * Create a missing directory chain with user-only permissions.
     *
     * @param string $directory Directory path.
     * @param int    $mode      Directory mode.
     * @return void
     */
    private static function ensureDirectory(string $directory, int $mode): void
    {
        if (is_dir($directory)) {
            return;
        }
        $parent = dirname($directory);
        if ($parent !== $directory) {
            self::ensureDirectory($parent, $mode);
        }
        if (!@mkdir($directory, $mode) && !is_dir($directory)) {
            throw new RuntimeException('could not create directory ' . $directory);
        }
        @chmod($directory, $mode);
    }

    /**
     * Create a private temporary staging directory beside the destination.
     *
     * @param string $parent Destination parent directory.
     * @return string Staging directory path.
     */
    private static function createStagingDirectory(string $parent): string
    {
        for ($attempt = 0; $attempt < 100; $attempt++) {
            $path = self::joinPath($parent, '.ssdev-config-new-' . bin2hex(random_bytes(6)));
            if (@mkdir($path, 0700)) {
                @chmod($path, 0700);
                return $path;
            }
        }
        throw new RuntimeException('could not create staging directory in ' . $parent);
    }

    /**
     * Remove a path recursively without following symlinks.
     *
     * @param string $path Path to remove.
     * @return void
     */
    private static function removeTree(string $path): void
    {
        $stat = self::lstatEntry($path);
        if ($stat === null) {
            return;
        }
        if (self::isSymbolicLink($stat) || !self::isDirectoryStat($stat)) {
            if (!@unlink($path)) {
                throw new RuntimeException('could not remove ' . $path);
            }
            return;
        }
        $entries = @scandir($path);
        if ($entries === false) {
            throw new RuntimeException('cannot read directory ' . $path);
        }
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            self::removeTree(self::joinPath($path, $entry));
        }
        if (!@rmdir($path)) {
            throw new RuntimeException('could not remove directory ' . $path);
        }
    }

    /**
     * Inspect a path without following a final symbolic link.
     *
     * @param string $path Path to inspect.
     * @return array<string, mixed>|null Lstat data, or null when missing.
     */
    private static function lstatEntry(string $path): ?array
    {
        $stat = @lstat($path);
        if ($stat !== false) {
            return $stat;
        }
        $code = self::statErrorCode($path);
        if ($code === 'ENOENT' || $code === 'ENOTDIR') {
            return null;
        }
        throw new RuntimeException($code . ': cannot access ' . $path);
    }

    /**
     * Test whether a path exists without following a final symbolic link.
     *
     * @param string $path Path to inspect.
     * @return bool Whether the path exists.
     */
    private static function exists(string $path): bool
    {
        return self::lstatEntry($path) !== null;
    }

    /**
     * Return the current process environment as an associative array.
     *
     * @return array<string,string> Environment values.
     */
    private static function currentEnvironment(): array
    {
        $environment = getenv();
        return is_array($environment) ? $environment : [];
    }

    /**
     * Test whether a path is absolute.
     *
     * @param string $path Path to inspect.
     * @return bool Whether the path starts at the filesystem root.
     */
    private static function isAbsolute(string $path): bool
    {
        return $path !== '' && $path[0] === '/';
    }

    /**
     * Join a base path and a single relative component.
     *
     * @param string $base      Base path.
     * @param string $component Relative component.
     * @return string Joined path.
     */
    private static function joinPath(string $base, string $component): string
    {
        if ($base === '/') {
            return '/' . $component;
        }
        return rtrim($base, '/') . '/' . $component;
    }

    /**
     * Normalize an absolute path lexically.
     *
     * @param string $path Absolute path.
     * @return string Normalized path.
     */
    private static function normalizePath(string $path): string
    {
        $parts = [];
        foreach (explode('/', $path) as $part) {
            if ($part === '' || $part === '.') {
                continue;
            }
            if ($part === '..') {
                array_pop($parts);
                continue;
            }
            $parts[] = $part;
        }
        return '/' . implode('/', $parts);
    }

    /**
     * Return a physical path for an existing path, or a lexical path for a missing one.
     *
     * @param string $value Path to canonicalize.
     * @return string Canonical path.
     */
    private static function canonical(string $value): string
    {
        $cwd = getcwd() ?: '/';
        $absolute = self::isAbsolute($value)
            ? self::normalizePath($value)
            : self::normalizePath(rtrim($cwd, '/') . '/' . $value);
        $missing = [];
        $current = $absolute;
        while (true) {
            $real = @realpath($current);
            if ($real !== false) {
                foreach ($missing as $part) {
                    $real = self::joinPath($real, $part);
                }
                return self::normalizePath($real);
            }
            $parent = dirname($current);
            if ($parent === $current) {
                return $absolute;
            }
            array_unshift($missing, basename($current));
            $current = $parent;
        }
    }

    /**
     * Compute a relative path from one absolute path to another.
     *
     * @param string $from Source path.
     * @param string $to   Target path.
     * @return string Relative path.
     */
    private static function relativePath(string $from, string $to): string
    {
        $from = self::normalizePath($from);
        $to = self::normalizePath($to);
        if ($from === $to) {
            return '';
        }
        $fromParts = $from === '/' ? [] : explode('/', ltrim($from, '/'));
        $toParts = $to === '/' ? [] : explode('/', ltrim($to, '/'));
        $index = 0;
        $max = min(count($fromParts), count($toParts));
        while ($index < $max && $fromParts[$index] === $toParts[$index]) {
            $index++;
        }
        $parts = array_fill(0, count($fromParts) - $index, '..');
        return implode('/', array_merge($parts, array_slice($toParts, $index)));
    }

    /**
     * Test whether a path lies inside a parent directory.
     *
     * @param string $child  Candidate child path.
     * @param string $parent Parent directory.
     * @return bool Whether the child is the parent or below it.
     */
    private static function isInside(string $child, string $parent): bool
    {
        $relative = self::relativePath($parent, $child);
        return $relative === ''
            || ($relative !== '..' && !str_starts_with($relative, '../') && !self::isAbsolute($relative));
    }

    /**
     * Test whether an lstat result describes a symbolic link.
     *
     * @param array<string, mixed> $stat Lstat data.
     * @return bool Whether the entry is a symbolic link.
     */
    private static function isSymbolicLink(array $stat): bool
    {
        return ($stat['mode'] & 0170000) === 0120000;
    }

    /**
     * Test whether an lstat result describes a directory.
     *
     * @param array<string, mixed> $stat Lstat data.
     * @return bool Whether the entry is a directory.
     */
    private static function isDirectoryStat(array $stat): bool
    {
        return ($stat['mode'] & 0170000) === 0040000;
    }

    /**
     * Test whether an lstat result describes a regular file.
     *
     * @param array<string, mixed> $stat Lstat data.
     * @return bool Whether the entry is a regular file.
     */
    private static function isRegularFileStat(array $stat): bool
    {
        return ($stat['mode'] & 0170000) === 0100000;
    }
}
