<?php

namespace Ssdev\Tests;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use ReflectionMethod;
use RuntimeException;
use Ssdev\AgentConfigCopy;

/**
 * Verifies the internal agent configuration copy utility.
 */
final class AgentConfigCopyTest extends TestCase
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
     * Create a copy fixture with a fake mountpoint probe.
     *
     * @return array<string, mixed> Fixture paths and options.
     */
    private function fixture(): array
    {
        $directory = $this->createDirectory('ssdev-agent-copy');
        $directory = realpath($directory) ?: $directory;
        $source = $directory . '/source';
        $home = $directory . '/home';
        $project = $directory . '/project';
        mkdir($source);
        mkdir($home);
        mkdir($project);
        $map = $directory . '/mountpoint-map.json';
        $log = $directory . '/mountpoint.log';
        file_put_contents($map, '{}');
        $mountpoint = $directory . '/mountpoint';
        $this->writeExecutable($mountpoint, implode("\n", [
            '#!' . PHP_BINARY,
            '<?php',
            '$map = json_decode((string) file_get_contents(' . var_export($map, true) . '), true);',
            '$args = array_slice($argv, 1);',
            'file_put_contents('
            . var_export($log, true)
            . ', json_encode($args, JSON_UNESCAPED_SLASHES) . "\n", FILE_APPEND);',
            '$directory = $args[1] ?? "";',
            'exit((int) ($map[$directory] ?? 32));',
            '',
        ]));
        return [
            'directory' => $directory,
            'source' => $source,
            'home' => $home,
            'project' => $project,
            'mountpoint' => $mountpoint,
            'mountpointMap' => $map,
            'mountpointLog' => $log,
            'options' => [
                'cwd' => $project,
                'env' => [
                    'SSDEV_PROJECT_DIR' => $project,
                    'SSDEV_APP_DIR' => $project . '/app',
                ],
                'mountpoint' => $mountpoint,
            ],
        ];
    }

    /**
     * Run the copy utility through the test bridge.
     *
     * @param array<string, mixed> $fixture   Fixture paths and options.
     * @param string               $agent     Agent name.
     * @param array<string, mixed> $overrides Option overrides.
     * @return array<string, mixed> Process result and decoded response.
     */
    private function copy(array $fixture, string $agent = 'pi', array $overrides = []): array
    {
        $options = array_merge($fixture['options'], $overrides);
        $request = json_encode([
            'agent' => $agent,
            'source' => $fixture['source'],
            'home' => $fixture['home'],
            'options' => $options,
        ], JSON_THROW_ON_ERROR);
        $environment = getenv();
        self::assertIsArray($environment);
        $result = $this->runProcess(
            [PHP_BINARY, __DIR__ . '/support/agentConfigCopyBridge.php'],
            $environment,
            $request,
            $fixture['project']
        );
        $decoded = json_decode($result['stdout'], true);
        return [
            'status' => $result['status'],
            'stdout' => $result['stdout'],
            'stderr' => $result['stderr'],
            'destination' => is_array($decoded) ? ($decoded['destination'] ?? null) : null,
            'error' => is_array($decoded) ? ($decoded['error'] ?? null) : null,
        ];
    }

    /**
     * Configure the fake mountpoint probe responses.
     *
     * @param array<string, mixed> $fixture  Fixture paths.
     * @param array<string, int>   $statuses Exit status by inspected path.
     * @return void
     */
    private function setMountpointStatuses(array $fixture, array $statuses): void
    {
        file_put_contents($fixture['mountpointMap'], json_encode($statuses, JSON_THROW_ON_ERROR));
    }

    /**
     * Read the arguments recorded by the fake mountpoint probe.
     *
     * @param array<string, mixed> $fixture Fixture paths.
     * @return list<list<string>> Recorded argument lists.
     */
    private function mountpointCalls(array $fixture): array
    {
        if (!file_exists($fixture['mountpointLog'])) {
            return [];
        }
        $calls = [];
        foreach (file($fixture['mountpointLog'], FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
            $decoded = json_decode($line, true);
            if (is_array($decoded)) {
                $calls[] = $decoded;
            }
        }
        return $calls;
    }

    /**
     * Provide the supported coding agents.
     *
     * @return array<string, array{0: string}> Agent data sets.
     */
    public static function agents(): array
    {
        return [
            'pi' => ['pi'],
            'copilot' => ['copilot'],
            'opencode' => ['opencode'],
        ];
    }

    /**
     * Provide mount inspection error statuses.
     *
     * @return array<string, array{0: int}> Status data sets.
     */
    public static function mountErrors(): array
    {
        return [
            'status 1' => [1],
            'status 2' => [2],
        ];
    }

    /**
     * Provide native destination override variables.
     *
     * @return array<string, array{0: string, 1: string}> Agent and variable data sets.
     */
    public static function nativeOverrides(): array
    {
        return [
            'pi' => ['pi', 'PI_CODING_AGENT_DIR'],
            'copilot' => ['copilot', 'COPILOT_HOME'],
            'opencode' => ['opencode', 'OPENCODE_CONFIG_DIR'],
        ];
    }

    /**
     * Verify the complete tree is copied into each agent's native directory.
     *
     * @param string $agent Agent name.
     * @return void
     */
    #[DataProvider('agents')]
    public function testCopiesCompleteTreeIntoNativeDirectory(string $agent): void
    {
        $f = $this->fixture();
        mkdir($f['source'] . '/nested');
        mkdir($f['source'] . '/empty');
        file_put_contents($f['source'] . '/nested/target.txt', "original\n");
        file_put_contents($f['source'] . '/.dotfile', "dotfile\n");
        file_put_contents($f['source'] . '/script', "#!/bin/sh\n");
        chmod($f['source'] . '/script', 0751);
        file_put_contents($f['directory'] . '/outside', "outside\n");
        symlink('nested/target.txt', $f['source'] . '/link');
        symlink('link', $f['source'] . '/chain');
        symlink('../outside', $f['source'] . '/external');
        symlink('/etc/passwd', $f['source'] . '/absolute');
        symlink('external', $f['source'] . '/external-chain');
        mkdir($f['source'] . '/other');
        symlink('target.txt', $f['source'] . '/nested/internal-link');
        symlink('../nested/target.txt', $f['source'] . '/other/alias');
        symlink('alias', $f['source'] . '/other/chain');
        symlink('../nested/internal-link', $f['source'] . '/other/nested-chain');

        $result = $this->copy($f, $agent);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame(
            realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES[$agent],
            $result['destination']
        );
        $destination = $result['destination'];
        self::assertSame("original\n", file_get_contents($destination . '/nested/target.txt'));
        self::assertSame("dotfile\n", file_get_contents($destination . '/.dotfile'));
        self::assertDirectoryExists($destination . '/empty');
        $scriptMode = fileperms($destination . '/script') & 0777;
        self::assertNotSame(0, $scriptMode & 0111);
        self::assertNotSame(0, $scriptMode & 0200);
        self::assertSame('nested/target.txt', readlink($destination . '/link'));
        self::assertSame('link', readlink($destination . '/chain'));
        self::assertSame('../nested/target.txt', readlink($destination . '/other/alias'));
        self::assertSame('alias', readlink($destination . '/other/chain'));
        self::assertSame("original\n", file_get_contents($destination . '/other/nested-chain'));
        foreach (['external', 'absolute', 'external-chain'] as $name) {
            self::assertFileDoesNotExist($destination . '/' . $name);
            self::assertFalse(is_link($destination . '/' . $name));
        }
        self::assertStringContainsString('skipping unsupported symlink', $result['stderr']);
        file_put_contents($destination . '/nested/target.txt', "runtime edit\n");
        self::assertSame("original\n", file_get_contents($f['source'] . '/nested/target.txt'));
    }

    /**
     * Verify a relative link with a missing intermediate before a parent component is skipped.
     *
     * @return void
     */
    public function testSkipsRelativeLinkWithMissingIntermediateBeforeParentComponent(): void
    {
        $f = $this->fixture();
        mkdir($f['source'] . '/common');
        file_put_contents($f['source'] . '/common/instructions.md', 'instructions');
        symlink('missing/../common/instructions.md', $f['source'] . '/bad');

        $result = $this->copy($f);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFalse(is_link($result['destination'] . '/bad'));
        self::assertFileDoesNotExist($result['destination'] . '/bad');
        self::assertSame(
            'instructions',
            file_get_contents($result['destination'] . '/common/instructions.md')
        );
        self::assertStringContainsString('missing path component', $result['stderr']);
    }

    /**
     * Verify a relative link with a regular file before a parent component is skipped.
     *
     * @return void
     */
    public function testSkipsRelativeLinkWithRegularFileBeforeParentComponent(): void
    {
        $f = $this->fixture();
        file_put_contents($f['source'] . '/a', 'regular file');
        file_put_contents($f['source'] . '/target', 'target');
        $this->createSymlink('a/../target', $f['source'] . '/zbad');

        $result = $this->copy($f);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFalse(is_link($result['destination'] . '/zbad'));
        self::assertFileDoesNotExist($result['destination'] . '/zbad');
        self::assertStringContainsString('non-directory path component', $result['stderr']);
    }

    /**
     * Verify read-only copied directories are made writable before removing unsupported links.
     *
     * @return void
     */
    public function testMakesReadOnlyCopiedDirectoriesWritableBeforeRemovingUnsupportedLinks(): void
    {
        $f = $this->fixture();
        $readOnly = $f['source'] . '/read-only';
        mkdir($readOnly);
        file_put_contents($readOnly . '/target', 'target');
        file_put_contents($f['directory'] . '/outside', 'outside');
        symlink('../outside', $readOnly . '/bad');
        chmod($readOnly . '/target', 0444);
        chmod($readOnly, 0555);

        try {
            $result = $this->copy($f);
            self::assertSame(0, $result['status'], $result['stderr']);
            $copied = $result['destination'] . '/read-only';
            self::assertFalse(is_link($copied . '/bad'));
            self::assertFileDoesNotExist($copied . '/bad');
            self::assertNotSame(0, (fileperms($copied) & 0777) & 0200);
            self::assertNotSame(0, (fileperms($copied . '/target') & 0777) & 0200);
            self::assertSame(0555, fileperms($readOnly) & 0777);
            self::assertTrue(is_link($readOnly . '/bad'));
            self::assertStringContainsString('skipping unsupported symlink', $result['stderr']);
        } finally {
            @chmod($readOnly, 0755);
        }
    }

    /**
     * Verify special files are warned about and skipped without changing the source.
     *
     * @return void
     */
    public function testWarnsAndSkipsSpecialFilesWithoutChangingSource(): void
    {
        $f = $this->fixture();
        $fifo = $f['source'] . '/fifo';
        if (function_exists('posix_mkfifo')) {
            self::assertTrue(posix_mkfifo($fifo, 0600));
        } else {
            $this->runProcess(['mkfifo', $fifo], getenv() ?: []);
        }

        $result = $this->copy($f);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFileDoesNotExist($result['destination'] . '/fifo');
        $stat = lstat($fifo);
        self::assertIsArray($stat);
        self::assertSame(0010000, $stat['mode'] & 0170000);
        self::assertStringContainsString('unsupported file', $result['stderr']);
    }

    /**
     * Verify a failed unsupported symlink removal throws a meaningful exception.
     *
     * @return void
     */
    public function testThrowsWhenUnsupportedSymlinkCannotBeRemoved(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('root can unlink in read-only directories');
        }
        $f = $this->fixture();
        $directory = $f['directory'] . '/read-only';
        mkdir($directory);
        file_put_contents($f['directory'] . '/outside', 'outside');
        symlink('../outside', $directory . '/bad');
        chmod($directory, 0555);
        try {
            $method = new ReflectionMethod(AgentConfigCopy::class, 'validateLinks');
            try {
                $method->invoke(null, $directory, $directory);
                self::fail('expected removal failure');
            } catch (RuntimeException $error) {
                self::assertStringContainsString(
                    'could not remove unsupported symlink bad',
                    $error->getMessage()
                );
            }
            self::assertTrue(is_link($directory . '/bad'));
        } finally {
            @chmod($directory, 0755);
        }
    }

    /**
     * Verify a failed unsupported special file removal throws a meaningful exception.
     *
     * @return void
     */
    public function testThrowsWhenUnsupportedFileCannotBeRemoved(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('root can unlink in read-only directories');
        }
        $f = $this->fixture();
        $directory = $f['directory'] . '/read-only';
        mkdir($directory);
        $fifo = $directory . '/fifo';
        if (function_exists('posix_mkfifo')) {
            self::assertTrue(posix_mkfifo($fifo, 0600));
        } else {
            $this->runProcess(['mkfifo', $fifo], getenv() ?: []);
        }
        chmod($directory, 0555);
        try {
            $method = new ReflectionMethod(AgentConfigCopy::class, 'validateLinks');
            try {
                $method->invoke(null, $directory, $directory);
                self::fail('expected removal failure');
            } catch (RuntimeException $error) {
                self::assertStringContainsString(
                    'could not remove unsupported file fifo',
                    $error->getMessage()
                );
            }
            self::assertFileExists($fifo);
        } finally {
            @chmod($directory, 0755);
        }
    }

    /**
     * Verify removal failure discards the staging copy and leaves the destination untouched.
     *
     * @return void
     */
    public function testDiscardsStagingAndKeepsDestinationWhenRemovalFails(): void
    {
        $f = $this->fixture();
        $destination = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        mkdir($destination, 0777, true);
        file_put_contents($destination . '/keep', 'persistent');
        file_put_contents($f['source'] . '/marker', 'new');
        file_put_contents($f['directory'] . '/outside', 'outside');
        symlink('../outside', $f['source'] . '/bad');
        $options = $f['options'];
        $options['unlink'] = static fn (string $path): bool => false;

        try {
            AgentConfigCopy::copyUserConfig('pi', $f['source'], $f['home'], $options);
            self::fail('expected removal failure');
        } catch (RuntimeException $error) {
            self::assertStringContainsString(
                'could not remove unsupported symlink bad',
                $error->getMessage()
            );
        }

        self::assertSame('persistent', file_get_contents($destination . '/keep'));
        self::assertSame('new', file_get_contents($f['source'] . '/marker'));
        foreach (scandir(dirname($destination)) ?: [] as $entry) {
            self::assertStringNotContainsString('.ssdev-config-new-', $entry);
        }
    }

    /**
     * Verify an empty selected directory is accepted.
     *
     * @return void
     */
    public function testAcceptsEmptySelectedDirectory(): void
    {
        $f = $this->fixture();

        $result = $this->copy($f);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame(['.', '..'], scandir($result['destination']));
    }

    /**
     * Verify an older runtime copy is replaced without changing the source.
     *
     * @return void
     */
    public function testReplacesOlderRuntimeCopyWithoutChangingSource(): void
    {
        $f = $this->fixture();
        $destination = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        mkdir($destination, 0777, true);
        file_put_contents($destination . '/old', 'old');
        file_put_contents($f['source'] . '/new', 'new');

        $result = $this->copy($f);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFileDoesNotExist($destination . '/old');
        self::assertSame('new', file_get_contents($destination . '/new'));
        self::assertFileDoesNotExist($f['source'] . '/old');
    }

    /**
     * Verify session copies stay isolated and refresh host changes.
     *
     * @return void
     */
    public function testKeepsSessionCopiesIsolatedAndRefreshesHostChanges(): void
    {
        $f = $this->fixture();
        $otherHome = $f['directory'] . '/other-home';
        mkdir($otherHome);
        $sourceFile = $f['source'] . '/settings.json';
        file_put_contents($sourceFile, 'host one');
        $first = $this->copy($f);
        $secondFixture = $f;
        $secondFixture['home'] = $otherHome;
        $second = $this->copy($secondFixture);
        self::assertSame(0, $first['status'], $first['stderr']);
        self::assertSame(0, $second['status'], $second['stderr']);
        file_put_contents($first['destination'] . '/settings.json', 'runtime edit');
        self::assertSame('host one', file_get_contents($second['destination'] . '/settings.json'));
        file_put_contents($sourceFile, 'host two');

        $firstNext = $this->copy($f);
        $secondNext = $this->copy($secondFixture);

        self::assertSame('host two', file_get_contents($firstNext['destination'] . '/settings.json'));
        self::assertSame('host two', file_get_contents($secondNext['destination'] . '/settings.json'));
        self::assertSame('host two', file_get_contents($sourceFile));
    }

    /**
     * Verify a symlinked native parent is refused instead of writing through it.
     *
     * @return void
     */
    public function testRefusesSymlinkedNativeParentInsteadOfWritingThroughIt(): void
    {
        $f = $this->fixture();
        symlink($f['project'], $f['home'] . '/.pi');

        $result = $this->copy($f);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('symlink', (string) $result['error']);
        self::assertFileDoesNotExist($f['project'] . '/.pi');
    }

    /**
     * Verify a native destination inside the project checkout is refused.
     *
     * @return void
     */
    public function testRefusesNativeDestinationInsideProjectCheckout(): void
    {
        $f = $this->fixture();
        $f['home'] = $f['project'];

        $result = $this->copy($f);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('inside or above', (string) $result['error']);
        self::assertFileDoesNotExist($f['project'] . '/.pi');
    }

    /**
     * Verify native destination environment overrides are ignored.
     *
     * @param string $agent    Agent name.
     * @param string $variable Override environment variable.
     * @return void
     */
    #[DataProvider('nativeOverrides')]
    public function testIgnoresNativeDestinationOverride(string $agent, string $variable): void
    {
        $f = $this->fixture();
        $redirected = $f['project'] . '/' . $agent . '-redirected';
        file_put_contents($f['source'] . '/marker', $agent);
        $env = array_merge($f['options']['env'], [$variable => $redirected]);

        $result = $this->copy($f, $agent, ['env' => $env]);
        $standard = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES[$agent];

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($standard, $result['destination']);
        self::assertSame($agent, file_get_contents($standard . '/marker'));
        self::assertFileDoesNotExist($redirected);
    }

    /**
     * Verify XDG_CONFIG_HOME is ignored without changing it.
     *
     * @return void
     */
    public function testIgnoresXdgConfigHomeWithoutChangingIt(): void
    {
        $f = $this->fixture();
        $xdg = $f['project'] . '/xdg';
        file_put_contents($f['source'] . '/marker', 'opencode');
        $env = array_merge($f['options']['env'], ['XDG_CONFIG_HOME' => $xdg]);

        $result = $this->copy($f, 'opencode', ['env' => $env]);
        $standard = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['opencode'];

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($standard, $result['destination']);
        self::assertSame('opencode', file_get_contents($standard . '/marker'));
        self::assertFileDoesNotExist($xdg);
    }

    /**
     * Verify a cyclic symlink in a parent directory is reported as ELOOP.
     *
     * @return void
     */
    public function testReportsCyclicParentSymlinkAsELOOP(): void
    {
        $f = $this->fixture();
        $loop = $f['directory'] . '/loop';
        self::assertTrue(symlink($loop, $loop));

        self::assertSame('ELOOP', AgentConfigCopy::statErrorCode($loop . '/config'));
    }

    /**
     * Verify a genuinely missing directory is reported as ENOENT.
     *
     * @return void
     */
    public function testReportsGenuinelyMissingDirectoryAsENOENT(): void
    {
        $f = $this->fixture();
        $missing = $f['directory'] . '/missing/config';

        self::assertSame('ENOENT', AgentConfigCopy::statErrorCode($missing));

        $missingFixture = $f;
        $missingFixture['source'] = $missing;
        $result = $this->copy($missingFixture);
        self::assertSame(1, $result['status']);
        self::assertStringContainsString(
            'cannot access selected configuration ' . $missing . ': ENOENT',
            (string) $result['error']
        );
    }

    /**
     * Verify ambiguous resolution failures fall back to EIO instead of ENOENT.
     *
     * @return void
     */
    public function testReportsAmbiguousResolutionFailureAsEIO(): void
    {
        $f = $this->fixture();

        self::assertSame('EIO', AgentConfigCopy::statErrorCode($f['source']));
    }

    /**
     * Verify an inaccessible parent directory is reported as EACCES.
     *
     * @return void
     */
    public function testReportsInaccessibleParentAsEACCES(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('root can traverse unreadable directories');
        }
        $f = $this->fixture();
        $unreadable = $f['directory'] . '/unreadable';
        mkdir($unreadable);
        chmod($unreadable, 0000);
        try {
            self::assertSame('EACCES', AgentConfigCopy::statErrorCode($unreadable . '/config'));
        } finally {
            @chmod($unreadable, 0700);
        }
    }

    /**
     * Verify overlong paths are reported as ENAMETOOLONG rather than missing.
     *
     * @return void
     */
    public function testReportsOverlongPathsAsENAMETOOLONG(): void
    {
        self::assertSame('ENAMETOOLONG', AgentConfigCopy::statErrorCode('/' . str_repeat('a', 256)));
        self::assertSame('ENAMETOOLONG', AgentConfigCopy::statErrorCode('/' . str_repeat('a/', 2049) . 'b'));
    }

    /**
     * Verify unknown agents, relative paths, symlinked sources, and roots are rejected.
     *
     * @return void
     */
    public function testRejectsInvalidAgentsSourcesAndHomes(): void
    {
        $f = $this->fixture();

        $unknown = $this->copy($f, 'unknown');
        self::assertSame(1, $unknown['status']);
        self::assertStringContainsString('unknown coding agent: unknown', (string) $unknown['error']);

        $relativeFixture = $f;
        $relativeFixture['source'] = 'relative-source';
        $relative = $this->copy($relativeFixture);
        self::assertSame(1, $relative['status']);
        self::assertStringContainsString('must be absolute paths', (string) $relative['error']);

        $linkedFixture = $f;
        $linkedFixture['source'] = $f['directory'] . '/linked-source';
        symlink($f['source'], $linkedFixture['source']);
        $linked = $this->copy($linkedFixture);
        self::assertSame(1, $linked['status']);
        self::assertStringContainsString('not a real directory', (string) $linked['error']);

        $rootSourceFixture = $f;
        $rootSourceFixture['source'] = '/';
        $rootSource = $this->copy($rootSourceFixture);
        self::assertSame(1, $rootSource['status']);
        self::assertStringContainsString('filesystem root as agent configuration', (string) $rootSource['error']);

        $rootHomeFixture = $f;
        $rootHomeFixture['home'] = '/';
        $rootHome = $this->copy($rootHomeFixture);
        self::assertSame(1, $rootHome['status']);
        self::assertStringContainsString('filesystem root as HOME', (string) $rootHome['error']);
    }

    /**
     * Verify a persistent native mount point is refused without deleting it.
     *
     * @return void
     */
    public function testRefusesPersistentNativeMountPointWithoutDeletingIt(): void
    {
        $f = $this->fixture();
        $destination = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        mkdir($destination, 0777, true);
        file_put_contents($destination . '/keep', 'persistent');
        file_put_contents($f['source'] . '/marker', 'new');
        $this->setMountpointStatuses($f, [$destination => 0]);

        $refused = $this->copy($f);
        self::assertSame(1, $refused['status']);
        self::assertStringContainsString('persistent mount point', (string) $refused['error']);
        self::assertSame('persistent', file_get_contents($destination . '/keep'));
        self::assertContains(['-q', $destination], $this->mountpointCalls($f));

        $this->setMountpointStatuses($f, []);
        $accepted = $this->copy($f);
        self::assertSame(0, $accepted['status'], $accepted['stderr']);
        self::assertFileDoesNotExist($destination . '/keep');
        self::assertSame('new', file_get_contents($destination . '/marker'));
    }

    /**
     * Verify a persistent parent mount is refused without deleting existing files.
     *
     * @return void
     */
    public function testRefusesPersistentParentMountWithoutDeletingExistingFiles(): void
    {
        $f = $this->fixture();
        $destination = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        $parent = dirname($destination);
        mkdir($destination, 0777, true);
        file_put_contents($destination . '/keep', 'persistent');
        file_put_contents($parent . '/parent-keep', 'persistent');
        file_put_contents($f['source'] . '/marker', 'new');
        $this->setMountpointStatuses($f, [$parent => 0]);

        $result = $this->copy($f);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('persistent mount point', (string) $result['error']);
        self::assertSame('persistent', file_get_contents($destination . '/keep'));
        self::assertSame('persistent', file_get_contents($parent . '/parent-keep'));
    }

    /**
     * Verify a persistent nested mount is refused without deleting existing files.
     *
     * @return void
     */
    public function testRefusesPersistentNestedMountWithoutDeletingExistingFiles(): void
    {
        $f = $this->fixture();
        $destination = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        $nested = $destination . '/nested';
        mkdir($nested, 0777, true);
        file_put_contents($nested . '/keep', 'persistent');
        file_put_contents($destination . '/old', 'old');
        file_put_contents($f['source'] . '/marker', 'new');
        $this->setMountpointStatuses($f, [$nested => 0]);

        $result = $this->copy($f);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('persistent mount point', (string) $result['error']);
        self::assertSame('persistent', file_get_contents($nested . '/keep'));
        self::assertSame('old', file_get_contents($destination . '/old'));
    }

    /**
     * Verify a failed mount inspection aborts without deleting existing files.
     *
     * @param int $status Mount inspection exit status.
     * @return void
     */
    #[DataProvider('mountErrors')]
    public function testAbortsSafelyWhenMountInspectionReturnsError(int $status): void
    {
        $f = $this->fixture();
        $destination = realpath($f['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        $nested = $destination . '/nested';
        mkdir($nested, 0777, true);
        file_put_contents($nested . '/keep', 'persistent');
        file_put_contents($f['source'] . '/marker', 'new');
        $this->setMountpointStatuses($f, [$nested => $status]);

        $result = $this->copy($f);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('could not inspect mount point', (string) $result['error']);
        self::assertSame('persistent', file_get_contents($nested . '/keep'));
        self::assertFileDoesNotExist($destination . '/marker');
    }

    /**
     * Run a process and capture its output and exit status.
     *
     * @param list<string>         $command Executable and arguments.
     * @param array<string,string> $env     Process environment.
     * @param string               $input   Data supplied to the process STDIN.
     * @param string|null          $cwd     Process working directory.
     * @return array{status: int, stdout: string, stderr: string} Process result.
     */
    private function runProcess(array $command, array $env, string $input = '', ?string $cwd = null): array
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
        if ($input !== '') {
            fwrite($pipes[0], $input);
        }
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
     * Create a symlink even when PHP refuses a target with an existing file component.
     *
     * @param string $target Symlink target.
     * @param string $link   Symlink path.
     * @return void
     */
    private function createSymlink(string $target, string $link): void
    {
        $pipes = [];
        $process = proc_open(
            ['ln', '-s', $target, $link],
            [1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes
        );
        self::assertIsResource($process);
        stream_get_contents($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        self::assertSame(0, proc_close($process), $stderr === false ? '' : $stderr);
    }

    /**
     * Write an executable script.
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
}
