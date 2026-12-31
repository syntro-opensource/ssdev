<?php

namespace Ssdev\Tests;

use PHPUnit\Framework\TestCase;
use Ssdev\ModuleProvisioning;
use stdClass;

/**
 * Verifies module provisioning behavior through its inline and in-process entry points.
 */
final class ModuleProvisioningTest extends TestCase
{
    /** @var list<string> */
    private array $directories = [];

    /**
     * Remove temporary directories created by the test.
     *
     * @return void
     */
    protected function tearDown(): void
    {
        foreach ($this->directories as $directory) {
            $this->removeTree($directory);
        }
        $this->directories = [];
    }

    /**
     * Build the inline PHP source used by host provisioning.
     *
     * @return string Concatenated PHP source without opening tags.
     */
    private static function inlineSource(): string
    {
        $source = '';
        foreach ([__DIR__ . '/../src/ModuleProvisioning.php', __DIR__ . '/../bin/module-provisioning.php'] as $file) {
            $contents = file_get_contents($file);
            self::assertNotFalse($contents);
            $source .= preg_replace('/^<\?php\s*/', '', $contents) . "\n";
        }
        return $source;
    }

    /**
     * Build a process environment with an optional fake Composer directory.
     *
     * @param string|null          $bin   Directory prepended to PATH.
     * @param array<string,string> $extra Additional environment values.
     * @return array<string,string> Process environment.
     */
    private function environment(?string $bin = null, array $extra = []): array
    {
        $env = getenv();
        self::assertIsArray($env);
        if ($bin !== null) {
            $env['PATH'] = $bin . PATH_SEPARATOR . ($env['PATH'] ?? '');
        }
        return array_merge($env, $extra);
    }

    /**
     * Run a process and capture its output and exit status.
     *
     * @param list<string>              $command Executable and arguments.
     * @param array<string,string>|null $env     Process environment.
     * @param string|null               $cwd     Working directory.
     * @return array{status: int, stdout: string, stderr: string} Process result.
     */
    private function runProcess(array $command, ?array $env = null, ?string $cwd = null): array
    {
        $pipes = [];
        $process = proc_open(
            $command,
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes,
            $cwd,
            $env
        );
        self::assertIsResource($process);
        fclose($pipes[0]);
        $stdout = stream_get_contents($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $status = proc_close($process);
        return [
            'status' => $status,
            'stdout' => $stdout === false ? '' : $stdout,
            'stderr' => $stderr === false ? '' : $stderr,
        ];
    }

    /**
     * Run provisioning through the inline CLI entry with a base64 payload.
     *
     * @param array<string, mixed> $payload  Provisioning payload.
     * @param string|null          $bin      Directory prepended to PATH.
     * @param array<string,string> $extraEnv Additional environment values.
     * @return array{status: int, stdout: string, stderr: string} Process result.
     */
    private function runPayload(array $payload, ?string $bin = null, array $extraEnv = []): array
    {
        $encoded = base64_encode(json_encode($payload, JSON_THROW_ON_ERROR));
        return $this->runProcess(
            [PHP_BINARY, '-r', self::inlineSource(), $encoded],
            $this->environment($bin, $extraEnv)
        );
    }

    /**
     * Create an initialized instance fixture with a separate module checkout.
     *
     * @return array{directory: string, root: string, moduleRoot: string, bin: string, link: string} Fixture paths.
     */
    private function appFixture(): array
    {
        $directory = $this->createDirectory('ssdev-provisioning');
        $root = $directory . '/instance';
        $moduleRoot = $directory . '/module';
        mkdir($root . '/vendor', 0777, true);
        mkdir($moduleRoot . '/development/app', 0777, true);
        mkdir($moduleRoot . '/another-app', 0777, true);
        file_put_contents($root . '/.ssdev-initialized', "initialized\n");
        file_put_contents($root . '/composer.json', '{}');
        file_put_contents($root . '/vendor/autoload.php', '<?php');
        file_put_contents($moduleRoot . '/composer.json', json_encode(['name' => 'syntro/test-module']));
        $bin = $directory . '/bin';
        mkdir($bin);
        $this->writeExecutable($bin . '/composer', "#!/bin/sh\nexit 73\n");
        return [
            'directory' => $directory,
            'root' => $root,
            'moduleRoot' => $moduleRoot,
            'bin' => $bin,
            'link' => $root . '/dev-app',
        ];
    }

    /**
     * Run an ensure action against a fixture.
     *
     * @param array<string, mixed> $fixture      Fixture paths.
     * @param mixed                $moduleApp    Module app path or null.
     * @param array<string,string> $extraEnv     Additional environment values.
     * @param array<string, mixed> $extraPayload Additional payload values.
     * @return array{status: int, stdout: string, stderr: string} Process result.
     */
    private function runFixture(array $fixture, mixed $moduleApp = null, array $extraEnv = [], array $extraPayload = []): array
    {
        $payload = array_merge([
            'action' => 'ensure',
            'root' => $fixture['root'],
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'recipe' => 'silverstripe/installer:^6',
            'moduleDeps' => new stdClass(),
            'moduleApp' => $moduleApp,
        ], $extraPayload);
        return $this->runPayload($payload, $fixture['bin'], $extraEnv);
    }

    /**
     * Generate a root Composer configuration through the inline entry point.
     *
     * @param array<string, mixed> $payload Build-config payload.
     * @return stdClass Generated Composer configuration.
     */
    private function buildConfig(array $payload): stdClass
    {
        $result = $this->runPayload($payload);
        self::assertSame(0, $result['status'], $result['stderr']);
        $decoded = json_decode($result['stdout'], false, 512, JSON_THROW_ON_ERROR);
        self::assertInstanceOf(stdClass::class, $decoded);
        return $decoded;
    }

    /**
     * Normalize a PHP value to its JSON object shape.
     *
     * @param mixed $value Value to normalize.
     * @return mixed JSON-decoded value.
     */
    private function jsonShape(mixed $value): mixed
    {
        return json_decode(json_encode($value, JSON_THROW_ON_ERROR), false, 512, JSON_THROW_ON_ERROR);
    }

    /**
     * Create and register a temporary directory.
     *
     * @param string $prefix Directory prefix.
     * @return string Created directory path.
     */
    private function createDirectory(string $prefix): string
    {
        $directory = sys_get_temp_dir() . '/' . $prefix . '-' . bin2hex(random_bytes(8));
        mkdir($directory, 0777, true);
        $this->directories[] = $directory;
        return $directory;
    }

    /**
     * Write an executable shell script.
     *
     * @param string $path     Script path.
     * @param string $contents Script contents.
     * @return void
     */
    private function writeExecutable(string $path, string $contents): void
    {
        file_put_contents($path, $contents);
        chmod($path, 0755);
    }

    /**
     * Recursively remove a path without following symlinks.
     *
     * @param string $path Path to remove.
     * @return void
     */
    private function removeTree(string $path): void
    {
        if (is_link($path)) {
            @unlink($path);
            return;
        }
        if (is_file($path)) {
            @chmod($path, 0600);
            @unlink($path);
            return;
        }
        if (!is_dir($path)) {
            return;
        }
        @chmod($path, 0700);
        $entries = scandir($path);
        if ($entries !== false) {
            foreach ($entries as $entry) {
                if ($entry !== '.' && $entry !== '..') {
                    $this->removeTree($path . '/' . $entry);
                }
            }
        }
        @rmdir($path);
    }

    /**
     * Read permission bits for a path.
     *
     * @param string $path Path to inspect.
     * @param int    $mask Permission mask.
     * @return int Masked permission bits.
     */
    private function mode(string $path, int $mask): int
    {
        clearstatcache(true, $path);
        $stat = stat($path);
        self::assertIsArray($stat);
        return $stat['mode'] & $mask;
    }

    /**
     * Read the inode for a path without following symlinks.
     *
     * @param string $path Path to inspect.
     * @return int Inode number.
     */
    private function inode(string $path): int
    {
        clearstatcache(true, $path);
        $stat = lstat($path);
        self::assertIsArray($stat);
        return $stat['ino'];
    }

    /**
     * Require POSIX user functions used by permission tests.
     *
     * @return void
     */
    private function requirePosix(): void
    {
        if (!function_exists('posix_getpwnam') || !function_exists('posix_geteuid')
            || !function_exists('posix_getpwuid')) {
            self::markTestSkipped('POSIX user functions are not available.');
        }
    }

    /**
     * Return the current operating-system user name.
     *
     * @return string Current user name.
     */
    private function currentUserName(): string
    {
        $this->requirePosix();
        $info = posix_getpwuid(posix_geteuid());
        if ($info === false) {
            self::markTestSkipped('The current user is not present in the password database.');
        }
        return $info['name'];
    }

    /**
     * Check whether the Composer executable is available.
     *
     * @return bool True when Composer can be executed.
     */
    private function composerAvailable(): bool
    {
        $pipes = [];
        $process = @proc_open(
            ['composer', '--version'],
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes
        );
        if (!is_resource($process)) {
            return false;
        }
        fclose($pipes[0]);
        stream_get_contents($pipes[1]);
        stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        return proc_close($process) === 0;
    }

    /**
     * Verify the in-process payload entry point provisions without the CLI entry.
     *
     * @return void
     */
    public function testInProcessEntryPointProvisionsWithPayload(): void
    {
        $fixture = $this->appFixture();
        ModuleProvisioning::provision([
            'action' => 'ensure',
            'root' => $fixture['root'],
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => [],
            'moduleApp' => 'development/app',
        ]);
        self::assertTrue(is_link($fixture['link']));
        self::assertSame($fixture['moduleRoot'] . '/development/app', readlink($fixture['link']));
    }

    /**
     * Verify the class file can be executed directly for agent helper mounts.
     *
     * @return void
     */
    public function testClassFileExecutesDirectly(): void
    {
        $fixture = $this->appFixture();
        $payload = base64_encode(json_encode([
            'action' => 'ensure',
            'root' => $fixture['root'],
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => new stdClass(),
            'moduleApp' => 'development/app',
        ], JSON_THROW_ON_ERROR));
        $result = $this->runProcess(
            [PHP_BINARY, __DIR__ . '/../src/ModuleProvisioning.php', $payload],
            $this->environment($fixture['bin'])
        );
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertTrue(is_link($fixture['link']));
        self::assertSame($fixture['moduleRoot'] . '/development/app', readlink($fixture['link']));
    }

    /**
     * Verify cleanup unlinks symlinks without changing their targets.
     *
     * @return void
     */
    public function testRemoveTreeUnlinksSymlinksWithoutChangingTargets(): void
    {
        $fixture = $this->createDirectory('ssdev-remove-tree');
        $outside = $this->createDirectory('ssdev-remove-tree-target');
        $nested = $outside . '/nested';
        $targetFile = $nested . '/file.txt';
        mkdir($nested);
        file_put_contents($targetFile, 'keep');
        chmod($targetFile, 0400);
        chmod($nested, 0500);
        chmod($outside, 0500);
        symlink($outside, $fixture . '/linked-directory');
        symlink($targetFile, $fixture . '/linked-file');
        $before = [
            $this->mode($outside, 07777),
            $this->mode($nested, 07777),
            $this->mode($targetFile, 07777),
        ];

        $this->removeTree($fixture);

        self::assertDirectoryDoesNotExist($fixture);
        self::assertDirectoryExists($outside);
        self::assertDirectoryExists($nested);
        self::assertFileExists($targetFile);
        self::assertSame('keep', file_get_contents($targetFile));
        self::assertSame($before, [
            $this->mode($outside, 07777),
            $this->mode($nested, 07777),
            $this->mode($targetFile, 07777),
        ]);
    }

    /**
     * Verify fresh installations repair assets without following symlinks.
     *
     * @return void
     */
    public function testPreparesInitialAssetsWithoutFollowingSymlinksOrChangingContents(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $directory = $fixture['directory'];
        $assets = $root . '/public/assets';
        $nested = $assets . '/existing';
        $outside = $directory . '/outside.txt';
        unlink($root . '/.ssdev-initialized');
        file_put_contents($outside, 'outside');
        chmod($outside, 0400);
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            "  create-project) mkdir -p project/public/assets/existing; printf 'keep upload' > project/public/assets/existing/upload.txt; ln -s '{$outside}' project/public/assets/external; chmod 400 project/public/assets/existing/upload.txt; chmod 500 project/public/assets/existing project/public/assets; echo '{}' > project/composer.json ;;",
            '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture, null, ['APACHE_RUN_USER' => $this->currentUserName()]);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertSame(0700, $this->mode($assets, 0700));
        self::assertSame(0700, $this->mode($nested, 0700));
        self::assertSame(0600, $this->mode($nested . '/upload.txt', 0600));
        self::assertSame(0400, $this->mode($outside, 0777));
        self::assertSame('keep upload', file_get_contents($nested . '/upload.txt'));
        self::assertSame($outside, readlink($assets . '/external'));
    }

    /**
     * Verify initialization rejects a symlinked public assets directory.
     *
     * @return void
     */
    public function testRejectsSymlinkedAssetsDirectoryDuringInitialization(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $outside = $fixture['directory'] . '/external-assets';
        unlink($root . '/.ssdev-initialized');
        mkdir($outside);
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            "  create-project) mkdir -p project/public; ln -s '{$outside}' project/public/assets; echo '{}' > project/composer.json ;;",
            '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture, null, ['APACHE_RUN_USER' => $this->currentUserName()]);
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('public/assets is a symlink', $result['stderr']);
        self::assertSame([], array_values(array_diff(scandir($outside), ['.', '..'])));
        self::assertFileDoesNotExist($root . '/.ssdev-initialized');
    }

    /**
     * Verify existing assets are not repaired during startup or updates.
     *
     * @return void
     */
    public function testDoesNotRepairExistingAssetsOnStartupOrDependencyUpdates(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $assets = $root . '/public/assets';
        $upload = $assets . '/existing/upload.txt';
        mkdir(dirname($upload), 0777, true);
        file_put_contents($upload, 'keep upload');
        chmod($upload, 0400);
        chmod(dirname($upload), 0500);
        chmod($assets, 0500);
        file_put_contents($root . '/.ssdev-base-composer.json', '{}');
        $this->writeExecutable($fixture['bin'] . '/composer', "#!/bin/sh\nexit 0\n");
        $userName = $this->currentUserName();
        $before = [
            $this->mode($assets, 07777),
            $this->mode(dirname($upload), 07777),
            $this->mode($upload, 07777),
        ];
        $result = $this->runFixture($fixture, 'development/app', ['APACHE_RUN_USER' => $userName]);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($fixture['moduleRoot'] . '/development/app', readlink($fixture['link']));
        $update = $this->runPayload([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => new stdClass(),
            'moduleApp' => 'development/app',
        ], $fixture['bin'], ['APACHE_RUN_USER' => $userName]);
        self::assertSame(0, $update['status'], $update['stderr']);
        self::assertSame('', $update['stderr']);
        $after = [
            $this->mode($assets, 07777),
            $this->mode(dirname($upload), 07777),
            $this->mode($upload, 07777),
        ];
        self::assertSame($before, $after);
        self::assertSame('keep upload', file_get_contents($upload));
    }

    /**
     * Verify dependency updates prepare only changed managed files for the agent group.
     *
     * @return void
     */
    public function testPreparesOnlyFilesChangedByDependencyUpdatesForAgentGroup(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $asset = $root . '/public/assets/existing.txt';
        $updatedFile = $root . '/vendor/example/dependency.txt';
        mkdir(dirname($asset), 0777, true);
        file_put_contents($asset, 'keep upload');
        file_put_contents($root . '/.ssdev-base-composer.json', '{}');
        $prepare = $this->runPayload([
            'action' => 'prepare-agent',
            'root' => $root,
        ], $fixture['bin']);
        self::assertSame(0, $prepare['status'], $prepare['stderr']);
        chmod($asset, 0400);
        $assetMode = $this->mode($asset, 07777);
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            '  update) mkdir -p vendor/example; echo dependency > vendor/example/dependency.txt; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runPayload([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => new stdClass(),
            'agent' => true,
        ], $fixture['bin']);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        clearstatcache(true, $updatedFile);
        $updatedStat = stat($updatedFile);
        self::assertIsArray($updatedStat);
        if (posix_geteuid() !== 0) {
            self::assertSame(posix_geteuid(), $updatedStat['uid']);
            self::assertSame(0600, $updatedStat['mode'] & 0600);
        } else {
            self::assertSame(33, $updatedStat['gid']);
            self::assertSame(060, $updatedStat['mode'] & 060);
        }
        self::assertSame($assetMode, $this->mode($asset, 07777));
        self::assertSame('keep upload', file_get_contents($asset));
    }

    /**
     * Verify agent preparation clears sticky-bit protection from the managed root.
     *
     * @return void
     */
    public function testClearsStickyBitProtectionFromManagedAgentRoot(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        chmod($fixture['root'], 01777);
        $result = $this->runPayload([
            'action' => 'prepare-agent',
            'root' => $fixture['root'],
        ], $fixture['bin']);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertSame(0, $this->mode($fixture['root'], 01000));
    }

    /**
     * Verify owned managed files are prepared without requiring GID 33 membership.
     *
     * @return void
     */
    public function testPreparesOwnedManagedFilesWithoutRequiringGroupMembership(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $managed = $root . '/vendor/example/dependency.txt';
        $outside = $fixture['directory'] . '/outside.txt';
        $link = $root . '/vendor/example/linked.txt';
        mkdir(dirname($managed), 0777, true);
        file_put_contents($managed, 'dependency');
        file_put_contents($outside, 'outside');
        chmod($managed, 0555);
        chmod($outside, 0400);
        symlink($outside, $link);
        clearstatcache(true, $managed);
        $before = stat($managed);
        self::assertIsArray($before);
        $result = $this->runPayload([
            'action' => 'prepare-agent',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
        ], $fixture['bin']);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        clearstatcache(true, $managed);
        $after = stat($managed);
        self::assertIsArray($after);
        if (posix_geteuid() !== 0) {
            self::assertSame($before['gid'], $after['gid']);
            self::assertSame(0600, $after['mode'] & 0600);
        } else {
            self::assertSame(33, $after['gid']);
            self::assertSame(060, $after['mode'] & 060);
        }
        self::assertSame(0111, $after['mode'] & 0111);
        self::assertSame(0400, $this->mode($outside, 0777));
        self::assertSame($outside, readlink($link));
    }

    /**
     * Verify custom resources are prepared without following symlinks.
     *
     * @return void
     */
    public function testPreparesCustomResourcesWithoutFollowingSymlinks(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $resources = $root . '/public/resources-test';
        $nested = $resources . '/nested';
        $resourceFile = $nested . '/resource.txt';
        $outside = $fixture['directory'] . '/outside';
        $outsideFile = $outside . '/file.txt';
        $asset = $root . '/public/assets/keep.txt';
        $nonRoot = posix_geteuid() !== 0;
        file_put_contents($root . '/composer.json', json_encode(['extra' => ['resources-dir' => 'resources-test']]));
        mkdir($nested, 0777, true);
        mkdir($outside, 0777, true);
        mkdir(dirname($asset), 0777, true);
        file_put_contents($resourceFile, 'resource');
        file_put_contents($outsideFile, 'outside');
        file_put_contents($asset, 'asset');
        symlink($outside, $resources . '/linked');
        chmod($resourceFile, 0400);
        chmod($nested, 0500);
        chmod($resources, 0500);
        chmod($outsideFile, 0400);
        chmod($outside, 0500);
        chmod($asset, 0400);
        $result = $this->runPayload([
            'action' => 'prepare-agent',
            'root' => $root,
        ], $fixture['bin']);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        if ($nonRoot) {
            self::assertSame(0700, $this->mode($resources, 0700));
            self::assertSame(0700, $this->mode($nested, 0700));
            self::assertSame(0600, $this->mode($resourceFile, 0600));
        } else {
            self::assertSame(070, $this->mode($resources, 070));
            self::assertSame(070, $this->mode($nested, 070));
            self::assertSame(060, $this->mode($resourceFile, 060));
        }
        self::assertSame(0500, $this->mode($outside, 0777));
        self::assertSame(0400, $this->mode($outsideFile, 0777));
        self::assertSame(0400, $this->mode($asset, 0777));
        self::assertSame($outside, readlink($resources . '/linked'));
    }

    /**
     * Verify public assets are rejected as agent resources without changing uploads.
     *
     * @return void
     */
    public function testRejectsPublicAssetsAsAgentResourcesWithoutChangingUploads(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $assets = $root . '/public/assets';
        $nested = $assets . '/existing';
        $upload = $nested . '/upload.txt';
        file_put_contents($root . '/composer.json', json_encode([
            'extra' => ['resources-dir' => 'assets'],
        ]));
        mkdir($nested, 0777, true);
        file_put_contents($upload, 'keep upload');
        chmod($upload, 0400);
        chmod($nested, 0500);
        chmod($assets, 0500);
        $result = $this->runPayload([
            'action' => 'prepare-agent',
            'root' => $root,
        ], $fixture['bin']);
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('public/assets', $result['stderr']);
        self::assertSame(0500, $this->mode($assets, 0777));
        self::assertSame(0500, $this->mode($nested, 0777));
        self::assertSame(0400, $this->mode($upload, 0777));
        self::assertSame('keep upload', file_get_contents($upload));
    }

    /**
     * Verify a symlinked public directory is rejected without changing external files.
     *
     * @return void
     */
    public function testRejectsSymlinkedPublicDirectoryWithoutChangingExternalFiles(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $outsidePublic = $fixture['directory'] . '/outside-public';
        $outsideResources = $outsidePublic . '/_resources';
        $nested = $outsideResources . '/nested';
        $resource = $nested . '/resource.txt';
        $unrelated = $outsidePublic . '/unrelated.txt';
        $upload = $outsidePublic . '/assets/upload.txt';
        mkdir($nested, 0777, true);
        mkdir(dirname($upload), 0777, true);
        file_put_contents($resource, 'external resource');
        file_put_contents($unrelated, 'unrelated');
        file_put_contents($upload, 'keep upload');
        chmod($resource, 0400);
        chmod($unrelated, 0400);
        chmod($upload, 0400);
        chmod($nested, 0500);
        chmod($outsideResources, 0500);
        chmod(dirname($upload), 0500);
        chmod($outsidePublic, 0500);
        symlink($outsidePublic, $root . '/public');
        $result = $this->runPayload([
            'action' => 'prepare-agent',
            'root' => $root,
        ], $fixture['bin']);
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('public is a symlink', $result['stderr']);
        self::assertSame(0400, $this->mode($resource, 0777));
        self::assertSame(0400, $this->mode($unrelated, 0777));
        self::assertSame(0400, $this->mode($upload, 0777));
        self::assertSame('external resource', file_get_contents($resource));
        self::assertSame('keep upload', file_get_contents($upload));
        self::assertTrue(is_link($root . '/public'));
    }

    /**
     * Verify unsafe agent resources fail before Composer updates run.
     *
     * @return void
     */
    public function testRejectsUnsafeAgentResourcesBeforeRunningComposerUpdates(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $composerMarker = $fixture['directory'] . '/composer-invoked';
        $upload = $root . '/public/assets/upload.txt';
        file_put_contents($root . '/composer.json', json_encode([
            'extra' => ['resources-dir' => 'assets'],
        ]));
        file_put_contents($root . '/.ssdev-base-composer.json', '{}');
        mkdir(dirname($upload), 0777, true);
        file_put_contents($upload, 'keep upload');
        chmod($upload, 0400);
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            "touch '{$composerMarker}'",
            'exit 73',
        ]));
        $result = $this->runPayload([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => new stdClass(),
            'requireInitialized' => true,
            'agent' => true,
        ], $fixture['bin']);
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('public/assets', $result['stderr']);
        self::assertFileDoesNotExist($composerMarker);
        self::assertSame(0400, $this->mode($upload, 0777));
        self::assertSame('keep upload', file_get_contents($upload));
    }

    /**
     * Verify an uninitialized instance is refused before running Composer.
     *
     * @return void
     */
    public function testRefusesUninitializedInstanceBeforeRunningComposer(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $composerMarker = $fixture['directory'] . '/composer-invoked';
        unlink($root . '/.ssdev-initialized');
        file_put_contents($root . '/.ssdev-base-composer.json', '{}');
        $this->writeExecutable($fixture['bin'] . '/composer', "#!/bin/sh\ntouch '{$composerMarker}'\n");
        $result = $this->runPayload([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => new stdClass(),
            'requireInitialized' => true,
        ], $fixture['bin']);
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('not initialized', $result['stderr']);
        self::assertFileDoesNotExist($composerMarker);
    }

    /**
     * Verify concurrent dependency updates are serialized by the shared lock.
     *
     * @return void
     */
    public function testSerializesConcurrentDependencyUpdatesWithSharedLock(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $log = $fixture['directory'] . '/lock.log';
        file_put_contents($root . '/.ssdev-base-composer.json', '{}');
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            '  update) echo start >> "$LOCK_LOG"; sleep 1; echo end >> "$LOCK_LOG" ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $encoded = base64_encode(json_encode([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => new stdClass(),
        ], JSON_THROW_ON_ERROR));
        $source = self::inlineSource();
        $env = $this->environment($fixture['bin'], ['LOCK_LOG' => $log]);
        $processes = [];
        for ($index = 0; $index < 2; $index++) {
            $pipes = [];
            $process = proc_open(
                [PHP_BINARY, '-r', $source, $encoded],
                [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
                $pipes,
                null,
                $env
            );
            self::assertIsResource($process);
            fclose($pipes[0]);
            $processes[] = [$process, $pipes];
        }
        foreach ($processes as [$process, $pipes]) {
            $stdout = stream_get_contents($pipes[1]);
            $stderr = stream_get_contents($pipes[2]);
            fclose($pipes[1]);
            fclose($pipes[2]);
            $status = proc_close($process);
            self::assertSame(0, $status, ($stderr === false ? '' : $stderr) . ($stdout === false ? '' : $stdout));
        }
        self::assertSame(['start', 'end', 'start', 'end'], explode("\n", trim((string) file_get_contents($log))));
    }

    /**
     * Verify a fresh installation creates assets before writing the marker.
     *
     * @return void
     */
    public function testCreatesAssetsDirectoryBeforeMarkingFreshInstallationComplete(): void
    {
        $this->requirePosix();
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        unlink($root . '/.ssdev-initialized');
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            '  create-project) mkdir -p project/public; echo "{}" > project/composer.json ;;',
            '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture, null, ['APACHE_RUN_USER' => $this->currentUserName()]);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertDirectoryExists($root . '/public/assets');
        self::assertFileExists($root . '/.ssdev-initialized');
    }

    /**
     * Verify the app link is created only after fresh Composer provisioning finishes.
     *
     * @return void
     */
    public function testCreatesAppLinkOnlyAfterFreshComposerProvisioning(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        unlink($root . '/.ssdev-initialized');
        file_put_contents($fixture['moduleRoot'] . '/development/app/source.php', 'original');
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'if test -e dev-app || test -L dev-app; then exit 81; fi',
            'case "$1" in',
            '  create-project) mkdir -p project/app; echo recipe > project/app/keep.txt; echo "{}" > project/composer.json ;;',
            '  update) mkdir -p vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture, 'development/app');
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertSame($fixture['moduleRoot'] . '/development/app', readlink($fixture['link']));
        self::assertSame('recipe', trim((string) file_get_contents($root . '/app/keep.txt')));
        self::assertSame('original', file_get_contents($fixture['moduleRoot'] . '/development/app/source.php'));
        self::assertFileExists($root . '/.ssdev-initialized');
    }

    /**
     * Verify incomplete recovery does not remove an unowned dev-app path.
     *
     * @return void
     */
    public function testDoesNotRemoveUnownedDevAppDuringIncompleteInitializationRecovery(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $target = $fixture['moduleRoot'] . '/another-app';
        unlink($root . '/.ssdev-initialized');
        symlink($target, $fixture['link']);
        $result = $this->runFixture($fixture, 'development/app');
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('not owned by ssdev', $result['stderr']);
        self::assertSame($target, readlink($fixture['link']));
        self::assertDirectoryExists($target);
        self::assertFileExists($root . '/composer.json');
    }

    /**
     * Verify the owned app link can be added, reused, retargeted, and removed without Composer.
     *
     * @return void
     */
    public function testSynchronizesOwnedAppLinkWithoutRunningComposer(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $link = $fixture['link'];
        self::assertSame(0, $this->runFixture($fixture)['status']);
        self::assertFalse(file_exists($link));
        self::assertSame(0, $this->runFixture($fixture, 'development/app')['status']);
        self::assertSame($fixture['moduleRoot'] . '/development/app', readlink($link));
        $inode = $this->inode($link);
        self::assertSame(0, $this->runFixture($fixture, 'development/app')['status']);
        self::assertSame($inode, $this->inode($link));
        self::assertSame(0, $this->runFixture($fixture, 'another-app')['status']);
        self::assertSame($fixture['moduleRoot'] . '/another-app', readlink($link));
        self::assertSame(0, $this->runFixture($fixture)['status']);
        self::assertFalse(file_exists($link));
        self::assertFileDoesNotExist($root . '/.ssdev-dev-app');
        self::assertDirectoryExists($fixture['moduleRoot'] . '/another-app');
    }

    /**
     * Verify a managed app link is preserved when no module app is configured.
     *
     * @return void
     */
    public function testPreservesManagedAppLinkWhenNoModuleAppIsConfigured(): void
    {
        $fixture = $this->appFixture();
        $target = $fixture['moduleRoot'] . '/development/app';
        symlink($target, $fixture['link']);
        file_put_contents($fixture['root'] . '/.ssdev-dev-app', $target);
        $result = $this->runFixture($fixture, null, [], ['preserveModuleApp' => true]);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertSame($target, readlink($fixture['link']));
        self::assertSame($target, file_get_contents($fixture['root'] . '/.ssdev-dev-app'));
    }

    /**
     * Verify a managed link remains valid in a sticky runtime directory.
     *
     * @return void
     */
    public function testPreservesManagedLinkInStickyRuntimeDirectory(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        chmod($root, 01777);
        self::assertSame(0, $this->runFixture($fixture, 'development/app')['status']);
        $source = $fixture['moduleRoot'] . '/development/app';
        clearstatcache(true, $source);
        $sourceOwner = stat($source);
        self::assertIsArray($sourceOwner);
        clearstatcache(true, $fixture['link']);
        $linkInfo = lstat($fixture['link']);
        self::assertIsArray($linkInfo);
        clearstatcache(true, $root);
        $rootStat = stat($root);
        self::assertIsArray($rootStat);
        self::assertSame($rootStat['uid'], $linkInfo['uid']);
        self::assertSame(0, $this->runFixture($fixture, 'development/app')['status']);
        self::assertSame($linkInfo['ino'], $this->inode($fixture['link']));
        clearstatcache(true, $source);
        $sourceAfter = stat($source);
        self::assertIsArray($sourceAfter);
        self::assertSame($sourceOwner['uid'], $sourceAfter['uid']);
    }

    /**
     * Verify an owned dangling link is removed without touching source files.
     *
     * @return void
     */
    public function testRemovesOwnedDanglingLinkWithoutTouchingSourceFiles(): void
    {
        $fixture = $this->appFixture();
        $link = $fixture['link'];
        self::assertSame(0, $this->runFixture($fixture, 'development/app')['status']);
        rename($fixture['moduleRoot'] . '/development/app', $fixture['moduleRoot'] . '/moved-app');
        self::assertTrue(is_link($link));
        self::assertSame(0, $this->runFixture($fixture)['status']);
        self::assertFalse(file_exists($link));
        self::assertDirectoryExists($fixture['moduleRoot'] . '/moved-app');
    }

    /**
     * Verify a user-replaced link is not removed when the option is removed.
     *
     * @return void
     */
    public function testDoesNotRemoveUserReplacedLinkWhenOptionIsRemoved(): void
    {
        $fixture = $this->appFixture();
        $link = $fixture['link'];
        self::assertSame(0, $this->runFixture($fixture, 'development/app')['status']);
        unlink($link);
        symlink($fixture['moduleRoot'] . '/another-app', $link);
        self::assertSame(0, $this->runFixture($fixture)['status']);
        self::assertSame($fixture['moduleRoot'] . '/another-app', readlink($link));
        $result = $this->runFixture($fixture, 'development/app');
        self::assertNotSame(0, $result['status']);
        self::assertStringContainsString('not owned by ssdev', $result['stderr']);
    }

    /**
     * Verify files, directories, and unrelated links at dev-app are rejected.
     *
     * @return void
     */
    public function testRejectsFilesDirectoriesAndUnrelatedLinksAtDevApp(): void
    {
        foreach (['file', 'directory', 'symlink'] as $type) {
            $fixture = $this->appFixture();
            $link = $fixture['link'];
            if ($type === 'file') {
                file_put_contents($link, 'user file');
            } elseif ($type === 'directory') {
                mkdir($link);
            } else {
                symlink($fixture['moduleRoot'] . '/another-app', $link);
            }
            $result = $this->runFixture($fixture, 'development/app');
            self::assertNotSame(0, $result['status']);
            self::assertStringContainsString('not owned by ssdev', $result['stderr']);
            if ($type === 'file') {
                self::assertTrue(is_file($link));
            } elseif ($type === 'directory') {
                self::assertTrue(is_dir($link));
            } else {
                self::assertTrue(is_link($link));
            }
            self::assertSame(0, $this->runFixture($fixture)['status']);
            self::assertTrue(is_link($link) || file_exists($link));
        }
    }

    /**
     * Verify invalid or escaping app paths are rejected before changing the instance.
     *
     * @return void
     */
    public function testRejectsInvalidOrEscapingAppPathsBeforeChangingInstance(): void
    {
        $fixture = $this->appFixture();
        $moduleRoot = $fixture['moduleRoot'];
        file_put_contents($moduleRoot . '/file', 'not a directory');
        symlink($fixture['directory'], $moduleRoot . '/escape');
        symlink($moduleRoot, $moduleRoot . '/root-link');
        $paths = ['', '/tmp', 'C:\\outside', '../', 'missing', 'file', 'escape', '.', 'development/..', 'root-link'];
        foreach ($paths as $appPath) {
            $result = $this->runFixture($fixture, $appPath);
            self::assertNotSame(0, $result['status'], $appPath);
            self::assertStringContainsString('ssdev.module-app', $result['stderr'], $appPath);
            self::assertFalse(file_exists($fixture['link']) || is_link($fixture['link']), $appPath);
        }
    }

    /**
     * Verify module-deps overlapping runtime requirements are rejected before Composer.
     *
     * @return void
     */
    public function testRejectsModuleDepsDuplicatingRuntimeRequirementsBeforeUpdatingComposer(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $base = ['require' => ['silverstripe/framework' => '^6']];
        $original = '{"name":"working/project","extra":{"keep":true}}';
        $marker = $fixture['directory'] . '/composer-invoked';
        file_put_contents($root . '/.ssdev-base-composer.json', json_encode($base));
        file_put_contents($root . '/composer.json', $original);
        $this->writeExecutable($fixture['bin'] . '/composer', "#!/bin/sh\ntouch '{$marker}'\nexit 0\n");
        $update = fn (array $moduleDeps): array => $this->runPayload([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => $moduleDeps,
        ], $fixture['bin']);
        foreach ([
            ['silverstripe/framework' => '^6'],
            ['silverstripe/framework' => '^7'],
            ['syntro/test-module' => 'dev-ssdev'],
        ] as $dependencies) {
            $result = $update($dependencies);
            $name = (string) array_key_first($dependencies);
            self::assertNotSame(0, $result['status']);
            self::assertStringContainsString($name, $result['stderr']);
            self::assertStringContainsString('already a runtime requirement', $result['stderr']);
            self::assertStringContainsString('cannot be specified in ssdev.module-deps', $result['stderr']);
            self::assertSame($original, file_get_contents($root . '/composer.json'));
            self::assertSame($base, json_decode((string) file_get_contents($root . '/.ssdev-base-composer.json'), true));
            self::assertFileDoesNotExist($marker);
            self::assertFileDoesNotExist($root . '/.ssdev-composer-candidate.json');
        }
        $success = $update(['phpunit/phpunit' => '^11']);
        self::assertSame(0, $success['status'], $success['stderr']);
        self::assertSame('', $success['stderr']);
        $generated = json_decode((string) file_get_contents($root . '/composer.json'), true);
        self::assertSame('^6', $generated['require']['silverstripe/framework']);
        self::assertSame('^11', $generated['require-dev']['phpunit/phpunit']);
        self::assertFileExists($marker);
    }

    /**
     * Verify Composer is skipped when the initialized instance is complete.
     *
     * @return void
     */
    public function testSkipsComposerWhenInitializedInstanceIsComplete(): void
    {
        $directory = $this->createDirectory('ssdev-initialized');
        $root = $directory . '/instance';
        $moduleDirectory = $directory . '/module';
        $bin = $directory . '/bin';
        mkdir($root . '/vendor', 0777, true);
        mkdir($moduleDirectory);
        mkdir($bin);
        file_put_contents($root . '/.ssdev-initialized', "initialized\n");
        file_put_contents($root . '/composer.json', '{}');
        file_put_contents($root . '/vendor/autoload.php', '<?php');
        file_put_contents($moduleDirectory . '/composer.json', json_encode(['name' => 'syntro/test-module']));
        $this->writeExecutable($bin . '/composer', "#!/bin/sh\nexit 73\n");
        $result = $this->runPayload([
            'action' => 'ensure',
            'root' => $root,
            'moduleManifest' => $moduleDirectory . '/composer.json',
            'recipe' => 'silverstripe/installer:^6',
            'moduleDeps' => new stdClass(),
        ], $bin);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFileExists($root . '/.ssdev-initialized');
    }

    /**
     * Verify a fresh project is created in an empty directory without replacing the lock.
     *
     * @return void
     */
    public function testCreatesFreshProjectInEmptyDirectoryWithoutReplacingLock(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $lock = $root . '/.ssdev-provision.lock';
        unlink($root . '/.ssdev-initialized');
        file_put_contents($lock, '');
        $lockInode = $this->inode($lock);
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            '  create-project)',
            '    if test "$5" != project || test -e project; then exit 91; fi',
            '    mkdir -p project/.recipe-hidden; printf recipe > project/.recipe-hidden/file; echo "{}" > project/composer.json ;;',
            '  update) mkdir -p vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertSame('recipe', file_get_contents($root . '/.recipe-hidden/file'));
        self::assertSame($lockInode, $this->inode($lock));
        self::assertFileExists($root . '/.ssdev-initialized');
    }

    /**
     * Verify a failed first initialization does not write the completion marker.
     *
     * @return void
     */
    public function testDoesNotMarkFailedFirstInitializationComplete(): void
    {
        $directory = $this->createDirectory('ssdev-failed-init');
        $root = $directory . '/instance';
        $moduleDirectory = $directory . '/module';
        $binDirectory = $directory . '/bin';
        mkdir($root, 0777, true);
        mkdir($moduleDirectory);
        mkdir($binDirectory);
        file_put_contents($root . '/partial-file', 'incomplete');
        file_put_contents($moduleDirectory . '/composer.json', json_encode(['name' => 'syntro/test-module']));
        $this->writeExecutable($binDirectory . '/composer', "#!/bin/sh\nexit 19\n");
        $result = $this->runPayload([
            'action' => 'ensure',
            'root' => $root,
            'moduleManifest' => $moduleDirectory . '/composer.json',
            'recipe' => 'silverstripe/installer:^6',
            'moduleDeps' => new stdClass(),
        ], $binDirectory);
        self::assertNotSame(0, $result['status']);
        self::assertFileDoesNotExist($root . '/.ssdev-initialized');
        self::assertFileDoesNotExist($root . '/partial-file');
    }

    /**
     * Verify a managed app link is preserved during fresh initialization.
     *
     * @return void
     */
    public function testPreservesManagedAppLinkDuringFreshInitialization(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        unlink($root . '/.ssdev-initialized');
        $target = $fixture['moduleRoot'] . '/development/app';
        symlink($target, $fixture['link']);
        file_put_contents($root . '/.ssdev-dev-app', $target);
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            "  create-project) mkdir -p project; echo '{}' > project/composer.json ;;",
            '  update) mkdir -p vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture, null, [], ['preserveModuleApp' => true]);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        self::assertSame($target, readlink($fixture['link']));
        self::assertSame($target, file_get_contents($root . '/.ssdev-dev-app'));
    }

    /**
     * Verify recipe configuration is preserved and module dependencies are merged.
     *
     * @return void
     */
    public function testPreservesRecipeConfigurationAndRegeneratesModuleDependencies(): void
    {
        $base = [
            'name' => 'silverstripe/installer',
            'require' => ['silverstripe/framework' => '^6'],
            'require-dev' => ['phpunit/phpunit' => '^10', 'phpstan/phpstan' => '^1'],
            'repositories' => [['type' => 'composer', 'url' => 'https://packages.example.test']],
            'config' => ['allow-plugins' => ['silverstripe/vendor-plugin' => true]],
            'scripts' => ['post-install-cmd' => ['echo recipe']],
            'autoload-dev' => ['psr-4' => ['Installer\\Tests\\' => 'tests/']],
        ];
        $payload = [
            'action' => 'build-config',
            'base' => $base,
            'moduleName' => 'syntro/example-module',
            'moduleDeps' => [
                'phpunit/phpunit' => '^11',
                'dnadesign/silverstripe-elemental' => '^6',
            ],
        ];
        $generated = $this->buildConfig($payload);
        self::assertSame($base['name'], $generated->name);
        self::assertSame('^6', $generated->require->{'silverstripe/framework'});
        self::assertSame('dev-ssdev', $generated->require->{'syntro/example-module'});
        self::assertEquals((object) [
            'type' => 'path',
            'url' => '/workspace/module',
            'options' => (object) [
                'symlink' => true,
                'reference' => 'config',
                'versions' => (object) ['syntro/example-module' => 'dev-ssdev'],
            ],
        ], $generated->repositories[0]);
        self::assertEquals((object) $base['repositories'][0], $generated->repositories[1]);
        self::assertEquals((object) [
            'phpunit/phpunit' => '^10, ^11',
            'phpstan/phpstan' => '^1',
            'dnadesign/silverstripe-elemental' => '^6',
        ], $generated->{'require-dev'});
        self::assertEquals($this->jsonShape($base['config']), $generated->config);
        self::assertEquals($this->jsonShape($base['scripts']), $generated->scripts);
        self::assertEquals($this->jsonShape($base['autoload-dev']), $generated->{'autoload-dev'});
        $withoutTools = $this->buildConfig(array_merge($payload, ['moduleDeps' => new stdClass()]));
        self::assertEquals((object) $base['require-dev'], $withoutTools->{'require-dev'});
    }

    /**
     * Verify recipe requirements for the local module are preserved.
     *
     * @return void
     */
    public function testPreservesRecipeRequirementsForLocalModule(): void
    {
        foreach ([
            ['section' => 'require', 'constraint' => '~6.0.0@stable'],
            ['section' => 'require', 'constraint' => '6.x-dev'],
            ['section' => 'require-dev', 'constraint' => '^6'],
        ] as $case) {
            $base = [
                'require' => ['php' => '^8.3'],
                'require-dev' => new stdClass(),
                'repositories' => [['type' => 'composer', 'url' => 'https://packages.example.test']],
            ];
            if ($case['section'] === 'require') {
                $base['require']['silverstripe/login-forms'] = $case['constraint'];
            } else {
                $base['require-dev'] = ['silverstripe/login-forms' => $case['constraint']];
            }
            $generated = $this->buildConfig([
                'action' => 'build-config',
                'base' => $base,
                'moduleName' => 'silverstripe/login-forms',
                'moduleDeps' => new stdClass(),
            ]);
            self::assertSame($case['constraint'], $generated->{$case['section']}->{'silverstripe/login-forms'});
            if ($case['section'] === 'require-dev') {
                self::assertFalse(property_exists($generated->require, 'silverstripe/login-forms'));
            }
            self::assertEquals((object) [
                'type' => 'path',
                'url' => '/workspace/module',
                'options' => (object) ['symlink' => true, 'reference' => 'config'],
            ], $generated->repositories[0]);
            self::assertEquals((object) $base['repositories'][0], $generated->repositories[1]);
        }
    }

    /**
     * Verify empty JSON objects are preserved and absent dev requirements stay absent.
     *
     * @return void
     */
    public function testPreservesEmptyJsonObjectsAndOmitsAbsentDevelopmentRequirements(): void
    {
        $base = [
            'config' => new stdClass(),
            'extra' => (object) [
                'nested' => new stdClass(),
                'list' => [],
                'entries' => [(object) ['empty' => new stdClass()]],
            ],
            'autoload' => (object) ['psr-4' => new stdClass()],
            'repositories' => [(object) [
                'type' => 'composer',
                'url' => 'https://example.test',
                'options' => new stdClass(),
            ]],
        ];
        $generate = fn (array $sourceBase, mixed $moduleDeps): stdClass => $this->buildConfig([
            'action' => 'build-config',
            'base' => $sourceBase,
            'moduleName' => 'syntro/example-module',
            'moduleDeps' => $moduleDeps,
        ]);
        $absent = $generate($base, new stdClass());
        self::assertFalse(property_exists($absent, 'require-dev'));
        self::assertEquals((object) ['syntro/example-module' => 'dev-ssdev'], $absent->require);
        self::assertEquals(new stdClass(), $absent->config);
        self::assertEquals($base['extra'], $absent->extra);
        self::assertEquals($base['autoload'], $absent->autoload);
        self::assertEquals($base['repositories'][0], $absent->repositories[1]);
        $withDev = $base;
        $withDev['require-dev'] = new stdClass();
        self::assertEquals(new stdClass(), $generate($withDev, new stdClass())->{'require-dev'});
        self::assertEquals(
            (object) ['phpunit/phpunit' => '^11'],
            $generate($base, ['phpunit/phpunit' => '^11'])->{'require-dev'}
        );
    }

    /**
     * Verify named repositories are preserved while the local module takes priority.
     *
     * @return void
     */
    public function testPreservesNamedRepositoriesWhileGivingLocalModulePriority(): void
    {
        $repositories = (object) [
            'ssdev-module' => (object) [
                'type' => 'composer',
                'url' => 'https://example.test',
                'options' => new stdClass(),
            ],
            'packagist' => false,
        ];
        $generated = $this->buildConfig([
            'action' => 'build-config',
            'base' => ['repositories' => $repositories],
            'moduleName' => 'syntro/example-module',
            'moduleDeps' => new stdClass(),
        ]);
        self::assertSame(['ssdev-module-local', 'ssdev-module', 'packagist'], array_keys(get_object_vars($generated->repositories)));
        self::assertSame('path', $generated->repositories->{'ssdev-module-local'}->type);
        self::assertEquals($repositories->{'ssdev-module'}, $generated->repositories->{'ssdev-module'});
        self::assertFalse($generated->repositories->packagist);
    }

    /**
     * Verify recipe object shapes survive fresh initialization.
     *
     * @return void
     */
    public function testPreservesRecipeObjectShapesDuringFreshInitialization(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $recipe = [
            'config' => new stdClass(),
            'extra' => (object) ['nested' => new stdClass(), 'list' => []],
        ];
        $recipeJson = json_encode($recipe, JSON_THROW_ON_ERROR);
        unlink($root . '/.ssdev-initialized');
        $this->writeExecutable($fixture['bin'] . '/composer', implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            "  create-project) mkdir project; printf '%s' '{$recipeJson}' > project/composer.json ;;",
            '  update) mkdir vendor; echo "<?php" > vendor/autoload.php ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $result = $this->runFixture($fixture);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', $result['stderr']);
        $generated = json_decode((string) file_get_contents($root . '/composer.json'), false, 512, JSON_THROW_ON_ERROR);
        self::assertEquals(new stdClass(), $generated->config);
        self::assertEquals($recipe['extra'], $generated->extra);
        self::assertFalse(property_exists($generated, 'require-dev'));
        self::assertEquals(
            json_decode($recipeJson, false, 512, JSON_THROW_ON_ERROR),
            json_decode((string) file_get_contents($root . '/.ssdev-base-composer.json'), false, 512, JSON_THROW_ON_ERROR)
        );
    }

    /**
     * Verify generated empty development requirements pass Composer validation.
     *
     * @return void
     */
    public function testGeneratedEmptyDevelopmentRequirementsPassComposerValidation(): void
    {
        if (!$this->composerAvailable()) {
            self::markTestSkipped('Composer is not available.');
        }
        $directory = $this->createDirectory('ssdev-composer-shapes');
        foreach ([new stdClass(), (object) ['require-dev' => new stdClass()]] as $extra) {
            $base = (object) array_merge(['name' => 'example/project', 'config' => new stdClass()], (array) $extra);
            $result = $this->runPayload([
                'action' => 'build-config',
                'base' => $base,
                'moduleName' => 'syntro/example-module',
                'moduleDeps' => new stdClass(),
            ]);
            self::assertSame(0, $result['status'], $result['stderr']);
            file_put_contents($directory . '/composer.json', $result['stdout']);
            $validate = $this->runProcess(
                ['composer', 'validate', '--no-check-publish', '--no-check-lock'],
                $this->environment(null, [
                    'COMPOSER_HOME' => $directory . '/composer-home',
                    'COMPOSER_DISABLE_NETWORK' => '1',
                ]),
                $directory
            );
            self::assertSame(0, $validate['status'], $validate['stderr']);
        }
    }

    /**
     * Verify saved recipe object shapes survive dependency updates.
     *
     * @return void
     */
    public function testPreservesSavedRecipeObjectShapesDuringDependencyUpdates(): void
    {
        $fixture = $this->appFixture();
        $root = $fixture['root'];
        $base = [
            'name' => 'example/recipe',
            'config' => new stdClass(),
            'extra' => (object) ['nested' => new stdClass(), 'list' => []],
        ];
        $baseJson = json_encode($base, JSON_THROW_ON_ERROR);
        file_put_contents($root . '/.ssdev-base-composer.json', $baseJson);
        $this->writeExecutable($fixture['bin'] . '/composer', "#!/bin/sh\nexit 0\n");
        $update = fn (mixed $moduleDeps): array => $this->runPayload([
            'action' => 'update',
            'root' => $root,
            'moduleManifest' => $fixture['moduleRoot'] . '/composer.json',
            'moduleDeps' => $moduleDeps,
        ], $fixture['bin']);
        $first = $update(['phpunit/phpunit' => '^11']);
        self::assertSame(0, $first['status'], $first['stderr']);
        self::assertSame('', $first['stderr']);
        $generated = json_decode((string) file_get_contents($root . '/composer.json'), false, 512, JSON_THROW_ON_ERROR);
        self::assertEquals(new stdClass(), $generated->config);
        self::assertEquals($base['extra'], $generated->extra);
        self::assertEquals((object) ['phpunit/phpunit' => '^11'], $generated->{'require-dev'});
        $second = $update(new stdClass());
        self::assertSame(0, $second['status'], $second['stderr']);
        self::assertSame('', $second['stderr']);
        $generated = json_decode((string) file_get_contents($root . '/composer.json'), false, 512, JSON_THROW_ON_ERROR);
        self::assertEquals(new stdClass(), $generated->config);
        self::assertEquals($base['extra'], $generated->extra);
        self::assertFalse(property_exists($generated, 'require-dev'));
        self::assertEquals(
            json_decode($baseJson, false, 512, JSON_THROW_ON_ERROR),
            json_decode((string) file_get_contents($root . '/.ssdev-base-composer.json'), false, 512, JSON_THROW_ON_ERROR)
        );
    }

    /**
     * Verify complete recipe and module dependency expressions are intersected.
     *
     * @return void
     */
    public function testIntersectsCompleteRecipeAndModuleDependencyExpressions(): void
    {
        foreach ([
            ['^10', '^10 || ^11', '^10, ^10 || ^10, ^11'],
            ['^10 || ^11', '^11', '^10, ^11 || ^11, ^11'],
            ['^10 | ^11', '^11 || ^12', '^10, ^11 || ^10, ^12 || ^11, ^11 || ^11, ^12'],
            ['>=1.0 <2.0 || >=3.0 <4.0', '>=1.5 <3.5', '>=1.0 <2.0, >=1.5 <3.5 || >=3.0 <4.0, >=1.5 <3.5'],
            ['1.0 - 2.0', '^1@dev || ^2@stable', '1.0 - 2.0, ^1@dev || 1.0 - 2.0, ^2@stable'],
            ['^10', '^10', '^10'],
        ] as [$recipeConstraint, $extraConstraint, $expected]) {
            $generated = $this->buildConfig([
                'action' => 'build-config',
                'base' => ['require-dev' => ['example/tool' => $recipeConstraint]],
                'moduleName' => 'syntro/example-module',
                'moduleDeps' => ['example/tool' => $extraConstraint],
            ]);
            self::assertSame($expected, $generated->{'require-dev'}->{'example/tool'});
        }
    }

    /**
     * Verify Composer resolves both sides of an intersected OR requirement.
     *
     * @return void
     */
    public function testComposerResolvesBothSidesOfIntersectedOrRequirement(): void
    {
        if (!$this->composerAvailable()) {
            self::markTestSkipped('Composer is not available.');
        }
        $directory = $this->createDirectory('ssdev-composer-intersection');
        $resolve = function (string $recipeConstraint, string $extraConstraint, string $version) use ($directory): int {
            $result = $this->runPayload([
                'action' => 'build-config',
                'base' => ['require-dev' => ['example/tool' => $recipeConstraint]],
                'moduleName' => 'syntro/example-module',
                'moduleDeps' => ['example/tool' => $extraConstraint],
            ]);
            self::assertSame(0, $result['status'], $result['stderr']);
            $generated = json_decode($result['stdout'], false, 512, JSON_THROW_ON_ERROR);
            unset($generated->require->{'syntro/example-module'});
            $generated->repositories = [
                (object) [
                    'type' => 'package',
                    'package' => (object) [
                        'name' => 'example/tool',
                        'version' => $version,
                        'type' => 'metapackage',
                    ],
                ],
                (object) ['packagist' => false],
            ];
            file_put_contents($directory . '/composer.json', json_encode($generated, JSON_THROW_ON_ERROR));
            return $this->runProcess(
                ['composer', 'update', '--dry-run', '--no-interaction', '--no-plugins', '--no-scripts'],
                $this->environment(null, [
                    'COMPOSER_HOME' => $directory . '/composer-home',
                    'COMPOSER_DISABLE_NETWORK' => '1',
                ]),
                $directory
            )['status'];
        };
        self::assertSame(0, $resolve('^10', '^10 || ^11', '10.0.0'));
        self::assertNotSame(0, $resolve('^10', '^10 || ^11', '11.0.0'));
        self::assertNotSame(0, $resolve('^10 || ^11', '^11', '10.0.0'));
        self::assertSame(0, $resolve('^10 || ^11', '^11', '11.0.0'));
        self::assertSame(0, $resolve('^10 || ^11', '^11 || ^12', '11.0.0'));
        self::assertNotSame(0, $resolve('^10 || ^11', '^11 || ^12', '12.0.0'));
        self::assertNotSame(0, $resolve('^10', '^11', '10.0.0'));
    }

    /**
     * Verify Composer enforces recipe constraints on the local path package.
     *
     * @return void
     */
    public function testComposerEnforcesRecipeConstraintsOnLocalPathPackage(): void
    {
        if (!$this->composerAvailable()) {
            self::markTestSkipped('Composer is not available.');
        }
        $directory = $this->createDirectory('ssdev-composer-recipe');
        $project = $directory . '/project';
        $moduleDirectory = $directory . '/module';
        mkdir($project);
        mkdir($moduleDirectory);
        $moduleName = 'syntro/example-module';
        $moduleManifest = $moduleDirectory . '/composer.json';
        $result = $this->runPayload([
            'action' => 'build-config',
            'base' => ['require' => [$moduleName => '~6.0.0@stable']],
            'moduleName' => $moduleName,
            'moduleDeps' => new stdClass(),
        ]);
        self::assertSame(0, $result['status'], $result['stderr']);
        $generated = json_decode($result['stdout'], false, 512, JSON_THROW_ON_ERROR);
        $generated->repositories[0]->url = $moduleDirectory;
        $generated->repositories[] = (object) ['packagist' => false];
        file_put_contents($project . '/composer.json', json_encode($generated, JSON_THROW_ON_ERROR));
        $runComposer = fn (): array => $this->runProcess(
            ['composer', 'update', '--no-interaction', '--no-plugins', '--no-scripts'],
            $this->environment(null, ['COMPOSER_HOME' => $directory . '/composer-home']),
            $project
        );
        file_put_contents($moduleManifest, json_encode(['name' => $moduleName, 'version' => '6.0.3']));
        $compatible = $runComposer();
        self::assertSame(0, $compatible['status'], $compatible['stderr']);
        self::assertTrue(is_link($project . '/vendor/' . $moduleName));
        file_put_contents($moduleManifest, json_encode(['name' => $moduleName, 'version' => '7.0.0']));
        $incompatible = $runComposer();
        self::assertNotSame(0, $incompatible['status']);
        self::assertStringContainsString('~6.0.0@stable', $incompatible['stderr']);
    }
}
