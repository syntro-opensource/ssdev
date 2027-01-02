<?php

namespace Ssdev\Tests;

use PHPUnit\Framework\TestCase;
use Ssdev\ModuleDependencyUpdater;
use stdClass;

/**
 * Verifies the container module dependency updater and its executable entry point.
 */
final class ModuleDependencyUpdaterTest extends TestCase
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
     * Create an initialized module-mode fixture with a fake Composer executable.
     *
     * @param array<string, mixed>|null $package  Module package.json ssdev configuration.
     * @param string                    $composer Fake Composer script body.
     * @return array{directory: string, moduleRoot: string, instanceRoot: string, bin: string, log: string, link: string} Fixture paths.
     */
    private function fixture(?array $package = null, string $composer = ''): array
    {
        $directory = $this->createDirectory('ssdev-updater');
        $directory = realpath($directory) ?: $directory;
        $moduleRoot = $directory . '/module';
        $instanceRoot = $directory . '/instance';
        $bin = $directory . '/bin';
        mkdir($moduleRoot . '/development/app', 0777, true);
        mkdir($instanceRoot . '/vendor', 0777, true);
        mkdir($bin);
        file_put_contents($instanceRoot . '/.ssdev-initialized', "initialized\n");
        file_put_contents($instanceRoot . '/.ssdev-base-composer.json', '{}');
        file_put_contents($instanceRoot . '/composer.json', '{}');
        file_put_contents($instanceRoot . '/vendor/autoload.php', '<?php');
        file_put_contents($moduleRoot . '/composer.json', json_encode(['name' => 'syntro/test-module']));
        file_put_contents($moduleRoot . '/package.json', json_encode([
            'ssdev' => $package ?? [
                'recipe' => 'silverstripe/installer:^6',
                'module-deps' => ['phpunit/phpunit' => '^11'],
                'module-app' => 'development/app',
            ],
        ]));
        $log = $directory . '/composer.log';
        $script = $composer === ''
            ? "#!/bin/sh\ncase \"\$1\" in\n  update) printf '%s\\n%s\\n%s\\n' \"\$1\" \"\$PWD\" \"\$COMPOSER_HOME\" >> '{$log}' ;;\n  vendor-expose) : ;;\n  *) exit 82 ;;\nesac\n"
            : $composer;
        $this->writeExecutable($bin . '/composer', $script);
        return [
            'directory' => $directory,
            'moduleRoot' => $moduleRoot,
            'instanceRoot' => $instanceRoot,
            'bin' => $bin,
            'log' => $log,
            'link' => $instanceRoot . '/dev-app',
        ];
    }

    /**
     * Build a process environment for the updater executable.
     *
     * @param array<string, mixed> $fixture Fixture paths.
     * @param array<string,string> $extra   Additional environment values.
     * @return array<string,string> Process environment.
     */
    private function environment(array $fixture, array $extra = []): array
    {
        $env = getenv();
        self::assertIsArray($env);
        return array_merge($env, [
            'PATH' => $fixture['bin'] . PATH_SEPARATOR . ($env['PATH'] ?? ''),
            'HOME' => '/home/agent',
            'SSDEV_MODULE_MODE' => '1',
            'SSDEV_MODULE_ROOT' => $fixture['moduleRoot'],
            'SSDEV_INSTANCE_ROOT' => $fixture['instanceRoot'],
        ], $extra);
    }

    /**
     * Run the updater executable.
     *
     * @param array<string,string> $environment Process environment.
     * @param list<string>         $arguments   Additional CLI arguments.
     * @param string               $input       Data supplied to the process STDIN.
     * @return array{status: int, stdout: string, stderr: string} Process result.
     */
    private function runUpdater(array $environment, array $arguments = [], string $input = ''): array
    {
        return $this->runProcess(
            [PHP_BINARY, __DIR__ . '/../bin/module-dependency-updater.php', ...$arguments],
            $environment,
            $input
        );
    }

    /**
     * Run a process and capture its output and exit status.
     *
     * @param list<string>         $command Executable and arguments.
     * @param array<string,string> $env     Process environment.
     * @param string               $input   Data supplied to the process STDIN.
     * @return array{status: int, stdout: string, stderr: string} Process result.
     */
    private function runProcess(array $command, array $env, string $input = ''): array
    {
        $pipes = [];
        $process = proc_open(
            $command,
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes,
            null,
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
     * Verify the updater builds the update payload from resolved module configuration.
     *
     * @return void
     */
    public function testBuildsUpdatePayloadFromResolvedConfiguration(): void
    {
        $fixture = $this->fixture();
        $environment = $this->environment($fixture);
        $config = ModuleDependencyUpdater::resolveConfig($environment);
        $payload = ModuleDependencyUpdater::buildPayload($environment, $config);

        self::assertSame('update', $payload['action']);
        self::assertSame($fixture['instanceRoot'], $payload['root']);
        self::assertSame($fixture['moduleRoot'] . '/composer.json', $payload['moduleManifest']);
        self::assertSame('silverstripe/installer:^6', $payload['recipe']);
        self::assertEquals((object) ['phpunit/phpunit' => '^11'], $payload['moduleDeps']);
        self::assertSame('development/app', $payload['moduleApp']);
        self::assertTrue($payload['requireInitialized']);
        self::assertTrue($payload['agent']);
        self::assertArrayNotHasKey('preserveModuleApp', $payload);
    }

    /**
     * Verify missing package.json uses fallback configuration and preserves the app link.
     *
     * @return void
     */
    public function testSupportsModuleWithoutPackageJsonAndPreservesManagedAppLink(): void
    {
        $fixture = $this->fixture();
        unlink($fixture['moduleRoot'] . '/package.json');
        $target = $fixture['moduleRoot'] . '/development/app';
        symlink($target, $fixture['link']);
        file_put_contents($fixture['instanceRoot'] . '/.ssdev-dev-app', $target);
        $environment = $this->environment($fixture, [
            'SSDEV_MODULE_CONFIG' => json_encode(['recipe' => 'example/fallback:^1', 'moduleDeps' => new stdClass()]),
        ]);

        $config = ModuleDependencyUpdater::resolveConfig($environment);
        $payload = ModuleDependencyUpdater::buildPayload($environment, $config);
        self::assertSame('example/fallback:^1', $payload['recipe']);
        self::assertEquals(new stdClass(), $payload['moduleDeps']);
        self::assertArrayNotHasKey('moduleApp', $payload);
        self::assertTrue($payload['preserveModuleApp']);

        $result = $this->runUpdater($environment);
        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($target, readlink($fixture['link']));
    }

    /**
     * Verify explicit CLI overrides keep precedence over package configuration.
     *
     * @return void
     */
    public function testKeepsExplicitCliOverridesAheadOfPackageConfiguration(): void
    {
        $fixture = $this->fixture();
        $environment = $this->environment($fixture, [
            'SSDEV_MODULE_CLI_OVERRIDES' => json_encode([
                'recipe' => 'example/cli-recipe:^4',
                'moduleDeps' => ['example/cli' => '^5'],
            ]),
        ]);

        $payload = ModuleDependencyUpdater::buildPayload(
            $environment,
            ModuleDependencyUpdater::resolveConfig($environment)
        );
        self::assertSame('example/cli-recipe:^4', $payload['recipe']);
        self::assertEquals((object) ['example/cli' => '^5'], $payload['moduleDeps']);
        self::assertSame('development/app', $payload['moduleApp']);
    }

    /**
     * Verify dotted CLI dependency overrides merge with fresh package settings.
     *
     * @return void
     */
    public function testMergesDottedCliDependencyOverridesWithFreshPackageSettings(): void
    {
        $fixture = $this->fixture([
            'recipe' => 'silverstripe/installer:^6',
            'module-deps' => [
                'phpunit/phpunit' => '^11',
                'example/fresh' => '^6',
                'example/cli' => '^1',
            ],
        ]);
        $environment = $this->environment($fixture, [
            'SSDEV_MODULE_CLI_OVERRIDES' => json_encode([
                'moduleDepsDotted' => ['example/cli' => '^5'],
            ]),
        ]);

        $payload = ModuleDependencyUpdater::buildPayload(
            $environment,
            ModuleDependencyUpdater::resolveConfig($environment)
        );
        self::assertEquals((object) [
            'phpunit/phpunit' => '^11',
            'example/fresh' => '^6',
            'example/cli' => '^5',
        ], $payload['moduleDeps']);
    }

    /**
     * Verify the updater runs provisioning with Composer home and current module settings.
     *
     * @return void
     */
    public function testUpdatesInstanceWithCurrentModuleConfigurationAndComposerHome(): void
    {
        $fixture = $this->fixture();
        $environment = $this->environment($fixture);

        $first = $this->runUpdater($environment);
        self::assertSame(0, $first['status'], $first['stderr']);
        $log = file($fixture['log'], FILE_IGNORE_NEW_LINES);
        self::assertIsArray($log);
        self::assertSame('update', $log[0]);
        self::assertSame($fixture['instanceRoot'], $log[1]);
        self::assertSame('/home/agent/.composer', $log[2]);
        $generated = json_decode((string) file_get_contents($fixture['instanceRoot'] . '/composer.json'), true);
        self::assertSame('^11', $generated['require-dev']['phpunit/phpunit']);
        self::assertSame($fixture['moduleRoot'] . '/development/app', readlink($fixture['link']));

        file_put_contents($fixture['moduleRoot'] . '/package.json', json_encode([
            'ssdev' => [
                'recipe' => 'example/changed-recipe:^2',
                'module-deps' => ['example/changed' => '^3'],
            ],
        ]));
        $second = $this->runUpdater($environment);
        self::assertSame(0, $second['status'], $second['stderr']);
        $generated = json_decode((string) file_get_contents($fixture['instanceRoot'] . '/composer.json'), true);
        self::assertSame('^3', $generated['require-dev']['example/changed']);
        self::assertArrayNotHasKey('phpunit/phpunit', $generated['require-dev']);
        self::assertFalse(is_link($fixture['link']) || file_exists($fixture['link']));
    }

    /**
     * Verify Composer home falls back to /tmp when HOME is unavailable.
     *
     * @return void
     */
    public function testFallsBackToTmpComposerHomeWithoutHome(): void
    {
        $fixture = $this->fixture();
        $environment = $this->environment($fixture);
        unset($environment['HOME']);

        $result = $this->runUpdater($environment);
        self::assertSame(0, $result['status'], $result['stderr']);
        $log = file($fixture['log'], FILE_IGNORE_NEW_LINES);
        self::assertIsArray($log);
        self::assertSame('/tmp/.composer', $log[2]);
    }

    /**
     * Verify the updater refuses execution outside module-mode agents.
     *
     * @return void
     */
    public function testRefusesExecutionOutsideModuleModeAgent(): void
    {
        $fixture = $this->fixture();
        $result = $this->runUpdater($this->environment($fixture, ['SSDEV_MODULE_MODE' => '0']));

        self::assertSame(1, $result['status']);
        self::assertStringContainsString(
            'ssdev-update-module-deps: available only for agents started by ssdev in module mode',
            $result['stderr']
        );
        self::assertFileDoesNotExist($fixture['log']);
    }

    /**
     * Verify the updater rejects command arguments.
     *
     * @return void
     */
    public function testRejectsArguments(): void
    {
        $fixture = $this->fixture();
        $result = $this->runUpdater($this->environment($fixture), ['unexpected']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('ssdev-update-module-deps: does not accept arguments', $result['stderr']);
        self::assertFileDoesNotExist($fixture['log']);
    }

    /**
     * Verify invalid environment JSON fails with a clear diagnostic.
     *
     * @return void
     */
    public function testRejectsInvalidEnvironmentJson(): void
    {
        $fixture = $this->fixture();
        $result = $this->runUpdater($this->environment($fixture, ['SSDEV_MODULE_CONFIG' => '{invalid']));

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('SSDEV_MODULE_CONFIG must contain JSON:', $result['stderr']);
        self::assertFileDoesNotExist($fixture['log']);
    }

    /**
     * Verify provisioning failures propagate with a non-zero status.
     *
     * @return void
     */
    public function testPropagatesProvisioningFailures(): void
    {
        $fixture = $this->fixture(null, "#!/bin/sh\nexit 73\n");
        $original = file_get_contents($fixture['instanceRoot'] . '/composer.json');

        $result = $this->runUpdater($this->environment($fixture));

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('ssdev-update-module-deps:', $result['stderr']);
        self::assertStringContainsString('Command failed with exit code 73', $result['stderr']);
        self::assertSame($original, file_get_contents($fixture['instanceRoot'] . '/composer.json'));
    }

    /**
     * Verify the updater requires an initialized instance.
     *
     * @return void
     */
    public function testRequiresInitializedInstance(): void
    {
        $fixture = $this->fixture();
        unlink($fixture['instanceRoot'] . '/.ssdev-initialized');

        $result = $this->runUpdater($this->environment($fixture));

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('The Silverstripe instance is not initialized', $result['stderr']);
        self::assertFileDoesNotExist($fixture['log']);
    }

    /**
     * Verify Composer cannot consume the calling agent's STDIN through the updater.
     *
     * @return void
     */
    public function testPreventsComposerFromConsumingCallerStdin(): void
    {
        $fixture = $this->fixture(null, implode("\n", [
            '#!/bin/sh',
            'case "$1" in',
            '  update) cat > "$SSDEV_TEST_STDIN_FILE" ;;',
            '  vendor-expose) : ;;',
            '  *) exit 82 ;;',
            'esac',
        ]));
        $stdinFile = $fixture['directory'] . '/composer-stdin';

        $result = $this->runUpdater(
            $this->environment($fixture, ['SSDEV_TEST_STDIN_FILE' => $stdinFile]),
            [],
            'supplied-stdin-data'
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('', file_get_contents($stdinFile));
    }

    /**
     * Verify the updater executable works through the container helper symlink path.
     *
     * @return void
     */
    public function testExecutableWorksThroughSymlink(): void
    {
        $fixture = $this->fixture();
        $symlink = $fixture['directory'] . '/ssdev-update-module-deps';
        symlink(__DIR__ . '/../bin/module-dependency-updater.php', $symlink);

        $result = $this->runProcess([$symlink], $this->environment($fixture));

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFileExists($fixture['log']);
    }
}
