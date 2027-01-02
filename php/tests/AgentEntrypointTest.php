<?php

namespace Ssdev\Tests;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Ssdev\AgentConfigCopy;
use Ssdev\AgentEntrypoint;

/**
 * Verifies the agent entrypoint logic, instruction injection, and target execution.
 */
final class AgentEntrypointTest extends TestCase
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
     * Create an entrypoint fixture with source, home, instructions, and fake commands.
     *
     * @return array<string, mixed> Fixture paths and environment.
     */
    private function fixture(): array
    {
        $directory = $this->createDirectory('ssdev-agent-entrypoint');
        $directory = realpath($directory) ?: $directory;
        $source = $directory . '/source';
        $home = $directory . '/home';
        $project = $directory . '/project';
        $bin = $directory . '/bin';
        $instructions = $directory . '/instructions';
        $fallback = $directory . '/fallback';
        foreach ([$source, $home, $project, $bin, $instructions, $fallback] as $folder) {
            mkdir($folder, 0777, true);
        }
        $mountpoint = $bin . '/mountpoint';
        $this->writeExecutable($mountpoint, '#!' . PHP_BINARY . "\n<?php\nexit(32);\n");
        $sleeper = $bin . '/sleeper';
        $this->writeExecutable($sleeper, implode("\n", [
            '#!' . PHP_BINARY,
            '<?php',
            'file_put_contents(getenv("SSDEV_TEST_PID_FILE"), (string) getmypid());',
            'pcntl_async_signals(true);',
            'pcntl_signal(SIGTERM, function (): void {',
            '    file_put_contents(getenv("SSDEV_TEST_EXIT_FILE"), "SIGTERM");',
            '    exit(42);',
            '});',
            'while (true) {',
            '    pcntl_signal_dispatch();',
            '    usleep(10000);',
            '}',
            '',
        ]));
        $inherited = getenv();
        self::assertIsArray($inherited);
        return [
            'directory' => $directory,
            'source' => $source,
            'home' => $home,
            'project' => $project,
            'bin' => $bin,
            'instructions' => $instructions,
            'fallback' => $fallback,
            'mountpoint' => $mountpoint,
            'sleeper' => $sleeper,
            'env' => array_merge($inherited, [
                'PATH' => $bin . PATH_SEPARATOR . ($inherited['PATH'] ?? ''),
                'HOME' => $home,
                'SSDEV_USER_CONFIG_DIR' => $source,
                'SSDEV_AGENT_NAME' => 'pi',
                'SSDEV_PROJECT_DIR' => $project,
                'SSDEV_APP_DIR' => $project . '/app',
            ]),
        ];
    }

    /**
     * Write a static instruction file for one agent and mode.
     *
     * @param array<string, mixed> $fixture Fixture paths.
     * @param string               $agent   Agent name.
     * @param string               $mode    Mode name.
     * @param string               $content File content.
     * @return void
     */
    private function writeInstructions(array $fixture, string $agent, string $mode, string $content): void
    {
        $directory = $fixture['instructions'] . '/' . $agent;
        if (!is_dir($directory)) {
            mkdir($directory, 0777, true);
        }
        file_put_contents($directory . '/' . $mode . '.md', $content);
    }

    /**
     * Return the native instruction file path for an agent.
     *
     * @param string $home  Container home path.
     * @param string $agent Agent name.
     * @return string Native instruction file path.
     */
    private function nativeFile(string $home, string $agent): string
    {
        $directory = $home . '/' . AgentConfigCopy::NATIVE_DIRECTORIES[$agent];
        return match ($agent) {
            'pi', 'opencode' => $directory . '/AGENTS.md',
            'copilot' => $directory . '/copilot-instructions.md',
            default => throw new \InvalidArgumentException('unknown agent: ' . $agent),
        };
    }

    /**
     * Return the personal instruction file name for an agent.
     *
     * @param string $agent Agent name.
     * @return string Personal instruction file name.
     */
    private function personalFile(string $agent): string
    {
        return $agent === 'copilot' ? 'copilot-instructions.md' : 'AGENTS.md';
    }

    /**
     * Run the entrypoint bridge with explicit environment and options.
     *
     * @param array<string, mixed> $fixture   Fixture paths.
     * @param list<string>         $arguments Entrypoint arguments.
     * @param array<string, mixed> $overrides Environment overrides; null removes a key.
     * @param array<string, mixed> $options   Internal option overrides.
     * @return array{status: int|null, signal: int|null, stdout: string, stderr: string} Process result.
     */
    private function runBridge(
        array $fixture,
        array $arguments,
        array $overrides = [],
        array $options = []
    ): array {
        $environment = $fixture['env'];
        foreach ($overrides as $key => $value) {
            if ($value === null) {
                unset($environment[$key]);
            } else {
                $environment[$key] = $value;
            }
        }
        $options = array_merge([
            'instructionsRoot' => $fixture['instructions'],
            'mountpoint' => $fixture['mountpoint'],
            'fallbackHome' => $fixture['fallback'],
        ], $options);
        $request = json_encode([
            'arguments' => $arguments,
            'environment' => $environment,
            'options' => $options,
        ], JSON_THROW_ON_ERROR);
        return $this->runProcess(
            [PHP_BINARY, __DIR__ . '/support/agentEntrypointBridge.php'],
            $environment,
            $request,
            $fixture['project']
        );
    }

    /**
     * Run the executable entrypoint with explicit environment.
     *
     * @param array<string, mixed> $fixture   Fixture paths.
     * @param list<string>         $arguments Entrypoint arguments.
     * @param array<string, mixed> $overrides Environment overrides; null removes a key.
     * @param string               $input     Data supplied to STDIN.
     * @return array{status: int|null, signal: int|null, stdout: string, stderr: string} Process result.
     */
    private function runExecutable(
        array $fixture,
        array $arguments,
        array $overrides = [],
        string $input = ''
    ): array {
        $environment = $fixture['env'];
        foreach ($overrides as $key => $value) {
            if ($value === null) {
                unset($environment[$key]);
            } else {
                $environment[$key] = $value;
            }
        }
        return $this->runProcess(
            [PHP_BINARY, __DIR__ . '/../bin/agent-entrypoint.php', ...$arguments],
            $environment,
            $input,
            $fixture['project']
        );
    }

    /**
     * Provide supported coding agents.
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
     * Provide agent and mode combinations.
     *
     * @return array<string, array{0: string, 1: string}> Agent and mode data sets.
     */
    public static function agentModes(): array
    {
        $cases = [];
        foreach (['pi', 'copilot', 'opencode'] as $agent) {
            foreach (['project', 'module'] as $mode) {
                $cases[$agent . '-' . $mode] = [$agent, $mode];
            }
        }
        return $cases;
    }

    /**
     * Provide modes that skip instruction injection.
     *
     * @return array<string, array{0: string|null}> Mode data sets.
     */
    public static function skippedModes(): array
    {
        return [
            'unknown' => ['unknown'],
            'empty' => [''],
            'unset' => [null],
        ];
    }

    /**
     * Provide usable HOME spellings that must be preserved.
     *
     * @return array<string, array{0: string}> HOME suffix data sets.
     */
    public static function homeSpellings(): array
    {
        return [
            'trailing slash' => ['/'],
            'dotted' => ['/.'],
        ];
    }

    /**
     * Verify target execution preserves streams, arguments, and exit status.
     *
     * @return void
     */
    public function testExecutesTargetWithStandardStreamsArgumentsAndExitStatus(): void
    {
        $fixture = $this->fixture();
        $script = 'cat; printf "out\n"; printf "err\n" >&2; '
            . 'printf "arg:%s\n" "$1"; exit 23';

        $result = $this->runExecutable(
            $fixture,
            ['sh', '-c', $script, 'sh', 'argument with spaces'],
            ['SSDEV_USER_CONFIG_DIR' => $fixture['directory'] . '/missing-source'],
            "stdin payload\n"
        );

        self::assertSame(23, $result['status']);
        self::assertNull($result['signal']);
        self::assertStringContainsString('stdin payload', $result['stdout']);
        self::assertStringContainsString('out', $result['stdout']);
        self::assertStringContainsString('arg:argument with spaces', $result['stdout']);
        self::assertStringContainsString('err', $result['stderr']);
    }

    /**
     * Verify a command runs unchanged when no coding agent is detected.
     *
     * @return void
     */
    public function testExecutesTargetWhenNoAgentIsDetected(): void
    {
        $fixture = $this->fixture();

        $result = $this->runExecutable(
            $fixture,
            ['sh', '-c', 'printf executed'],
            [
                'SSDEV_AGENT_NAME' => null,
                'SSDEV_USER_CONFIG_DIR' => $fixture['directory'] . '/missing-source',
            ]
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('executed', $result['stdout']);
    }

    /**
     * Verify target execution still resolves commands when PATH is unset.
     *
     * @return void
     */
    public function testExecutesTargetWhenPathIsUnset(): void
    {
        $fixture = $this->fixture();

        $result = $this->runBridge(
            $fixture,
            ['sh', '-c', 'printf executed'],
            [
                'PATH' => null,
                'SSDEV_MODE' => 'unknown',
            ]
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('executed', $result['stdout']);
    }

    /**
     * Verify missing agent and command errors preserve their messages and status.
     *
     * @return void
     */
    public function testReportsMissingAgentAndCommandErrors(): void
    {
        $fixture = $this->fixture();

        $missingAgent = $this->runExecutable($fixture, [], ['SSDEV_AGENT_NAME' => null]);
        self::assertSame(1, $missingAgent['status']);
        self::assertSame("ssdev: missing agent command\n", $missingAgent['stderr']);

        $missingCommand = $this->runExecutable($fixture, []);
        self::assertSame(1, $missingCommand['status']);
        self::assertSame("ssdev: missing command for pi\n", $missingCommand['stderr']);

        $unknownMissingCommand = $this->runExecutable(
            $fixture,
            [],
            ['SSDEV_AGENT_NAME' => 'unknown']
        );
        self::assertSame(1, $unknownMissingCommand['status']);
        self::assertSame("ssdev: missing command for unknown\n", $unknownMissingCommand['stderr']);
    }

    /**
     * Verify unsupported agent names are rejected.
     *
     * @return void
     */
    public function testRejectsUnsupportedAgentName(): void
    {
        $fixture = $this->fixture();

        $result = $this->runExecutable(
            $fixture,
            ['true'],
            ['SSDEV_AGENT_NAME' => 'unknown']
        );

        self::assertSame(1, $result['status']);
        self::assertSame("ssdev: unsupported agent name: unknown\n", $result['stderr']);
    }

    /**
     * Verify the agent is detected from SSDEV_AGENT_NAME before target execution.
     *
     * @return void
     */
    public function testDetectsAgentFromEnvironmentBeforeExecutingTarget(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project pi\n");

        $result = $this->runBridge($fixture, [
            'sh',
            '-c',
            'test -f "$HOME/.pi/agent/AGENTS.md" && printf ready',
        ], ['SSDEV_MODE' => 'project']);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame('ready', $result['stdout']);
        self::assertSame(
            "project pi\n",
            file_get_contents($this->nativeFile($fixture['home'], 'pi'))
        );
    }

    /**
     * Verify the agent is detected from the command basename.
     *
     * @return void
     */
    public function testDetectsAgentFromCommandBasename(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'copilot', 'project', "project copilot\n");
        $command = $fixture['bin'] . '/copilot';
        $this->writeExecutable($command, "#!/bin/sh\nexit 0\n");

        $result = $this->runBridge(
            $fixture,
            [$command],
            ['SSDEV_AGENT_NAME' => null, 'SSDEV_MODE' => 'project']
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame(
            "project copilot\n",
            file_get_contents($this->nativeFile($fixture['home'], 'copilot'))
        );
    }

    /**
     * Verify mode-specific instructions are installed and personal content is preserved.
     *
     * @param string $agent Agent name.
     * @param string $mode  Mode name.
     * @return void
     */
    #[DataProvider('agentModes')]
    public function testInstallsModeSpecificInstructionsAndMergesPersonalContent(string $agent, string $mode): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, $agent, 'project', "## Project\n\nproject text\n");
        $this->writeInstructions($fixture, $agent, 'module', "## Module\n\nmodule text\n");
        $personal = "## Personal\n\n- [x] keep **formatting**\n*no final newline*";
        $personalPath = $fixture['source'] . '/' . $this->personalFile($agent);
        file_put_contents($personalPath, $personal);
        $expected = ($mode === 'project' ? "## Project\n\nproject text\n" : "## Module\n\nmodule text\n")
            . "\n\n" . $personal;

        $first = $this->runBridge(
            $fixture,
            ['true'],
            ['SSDEV_AGENT_NAME' => $agent, 'SSDEV_MODE' => $mode]
        );
        self::assertSame(0, $first['status'], $first['stderr']);
        $native = $this->nativeFile($fixture['home'], $agent);
        self::assertSame($expected, file_get_contents($native));
        self::assertSame($personal, file_get_contents($personalPath));

        $second = $this->runBridge(
            $fixture,
            ['true'],
            ['SSDEV_AGENT_NAME' => $agent, 'SSDEV_MODE' => $mode]
        );
        self::assertSame(0, $second['status'], $second['stderr']);
        self::assertSame($expected, file_get_contents($native));
    }

    /**
     * Verify unset, empty, and unknown modes skip instruction injection.
     *
     * @param string|null $mode Mode value, or null to remove the variable.
     * @return void
     */
    #[DataProvider('skippedModes')]
    public function testSkipsContextForUnknownModes(?string $mode): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "## Project\n");
        $personal = "personal only\n";
        file_put_contents($fixture['source'] . '/AGENTS.md', $personal);

        $result = $this->runBridge(
            $fixture,
            ['true'],
            ['SSDEV_MODE' => $mode]
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($personal, file_get_contents($this->nativeFile($fixture['home'], 'pi')));
    }

    /**
     * Verify a missing source still creates a fresh empty copy before context injection.
     *
     * @return void
     */
    public function testCreatesFreshEmptyCopyAndRemovesPreinstalledFilesWithoutSource(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");
        $native = $this->nativeFile($fixture['home'], 'pi');
        mkdir(dirname($native), 0777, true);
        file_put_contents($native, "preinstalled\n");
        file_put_contents(dirname($native) . '/old', "old\n");

        $result = $this->runBridge(
            $fixture,
            ['true'],
            [
                'SSDEV_MODE' => 'project',
                'SSDEV_USER_CONFIG_DIR' => $fixture['directory'] . '/missing-source',
            ]
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFileDoesNotExist(dirname($native) . '/old');
        self::assertSame("project only\n", file_get_contents($native));
    }

    /**
     * Verify a cyclic symlink in the staging parent aborts startup instead of skipping config.
     *
     * @return void
     */
    public function testRejectsCyclicParentSymlinkAndDoesNotStart(): void
    {
        $fixture = $this->fixture();
        $loop = $fixture['directory'] . '/loop';
        self::assertTrue(symlink($loop, $loop));
        $marker = $fixture['directory'] . '/executed';
        $command = $fixture['bin'] . '/marker';
        $this->writeExecutable($command, "#!/bin/sh\nprintf executed > " . escapeshellarg($marker) . "\n");

        $result = $this->runBridge(
            $fixture,
            [$command],
            [
                'SSDEV_MODE' => null,
                'SSDEV_USER_CONFIG_DIR' => $loop . '/config',
            ]
        );

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('cannot access ' . $loop . '/config: ELOOP', $result['stderr']);
        self::assertFileDoesNotExist($marker);
    }

    /**
     * Verify removal failure discards staging, keeps native config, and stops startup.
     *
     * @return void
     */
    public function testStopsWhenUnsupportedEntryCannotBeRemoved(): void
    {
        $fixture = $this->fixture();
        $destination = realpath($fixture['home']) . '/' . AgentConfigCopy::NATIVE_DIRECTORIES['pi'];
        mkdir($destination, 0777, true);
        file_put_contents($destination . '/keep', 'persistent');
        file_put_contents($fixture['directory'] . '/outside', 'outside');
        symlink('../outside', $fixture['source'] . '/bad');
        $marker = $fixture['directory'] . '/executed';
        $command = $fixture['bin'] . '/marker';
        $this->writeExecutable($command, "#!/bin/sh\nprintf executed > " . escapeshellarg($marker) . "\n");
        $environment = $fixture['env'];
        unset($environment['SSDEV_MODE']);

        $status = AgentEntrypoint::run(
            [$command],
            $environment,
            [
                'instructionsRoot' => $fixture['instructions'],
                'mountpoint' => $fixture['mountpoint'],
                'fallbackHome' => $fixture['fallback'],
                'unlink' => static fn (string $path): bool => false,
            ]
        );

        self::assertSame(1, $status);
        self::assertSame('persistent', file_get_contents($destination . '/keep'));
        self::assertFileDoesNotExist($marker);
        foreach (scandir(dirname($destination)) ?: [] as $entry) {
            self::assertStringNotContainsString('.ssdev-config-new-', $entry);
        }
    }

    /**
     * Verify missing instruction files stop startup before target execution.
     *
     * @return void
     */
    public function testMissingInstructionsStopBeforeTargetExecution(): void
    {
        $fixture = $this->fixture();
        $marker = $fixture['directory'] . '/executed';
        $command = $fixture['bin'] . '/marker';
        $this->writeExecutable($command, "#!/bin/sh\nprintf executed > " . escapeshellarg($marker) . "\n");

        $result = $this->runBridge(
            $fixture,
            [$command],
            ['SSDEV_MODE' => 'project']
        );

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('cannot read pi project instructions', $result['stderr']);
        self::assertStringContainsString('could not prepare native instructions', $result['stderr']);
        self::assertFileDoesNotExist($marker);
    }

    /**
     * Verify symlinked native instruction files are refused.
     *
     * @return void
     */
    public function testRejectsSymlinkedNativeInstructionFile(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");
        file_put_contents($fixture['source'] . '/target.md', 'do not change');
        symlink('target.md', $fixture['source'] . '/AGENTS.md');

        $result = $this->runBridge($fixture, ['true'], ['SSDEV_MODE' => 'project']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('refusing to write through symlink', $result['stderr']);
        self::assertSame('do not change', file_get_contents($fixture['source'] . '/target.md'));
    }

    /**
     * Verify non-regular native instruction destinations are refused.
     *
     * @return void
     */
    public function testRejectsNonRegularNativeInstructionPath(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");
        mkdir($fixture['source'] . '/AGENTS.md');

        $result = $this->runBridge($fixture, ['true'], ['SSDEV_MODE' => 'project']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('native instruction path is not a regular file', $result['stderr']);
    }

    /**
     * Verify symlinked native directories are not followed.
     *
     * @return void
     */
    public function testRejectsSymlinkedNativeDirectory(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");
        $target = $fixture['directory'] . '/target-dir';
        mkdir($target);
        mkdir($fixture['home'] . '/.pi', 0777, true);
        symlink($target, $fixture['home'] . '/.pi/agent');

        $result = $this->runBridge($fixture, ['true'], ['SSDEV_MODE' => 'project']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('symlink', $result['stderr']);
        self::assertSame(['.', '..'], scandir($target));
    }

    /**
     * Verify invalid or unreadable staging paths fail before target execution.
     *
     * @return void
     */
    public function testRejectsInvalidStagingPaths(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");
        $notDirectory = $fixture['directory'] . '/not-a-directory';
        file_put_contents($notDirectory, 'file');

        $result = $this->runBridge(
            $fixture,
            ['true'],
            ['SSDEV_MODE' => 'project', 'SSDEV_USER_CONFIG_DIR' => $notDirectory]
        );
        self::assertSame(1, $result['status']);
        self::assertStringContainsString(
            'user configuration staging path is not a real directory',
            $result['stderr']
        );

        $unreadable = $fixture['directory'] . '/unreadable';
        mkdir($unreadable);
        $staging = $unreadable . '/config';
        chmod($unreadable, 0000);
        try {
            if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
                self::markTestSkipped('root can traverse unreadable staging paths');
            }
            $unreadableResult = $this->runBridge(
                $fixture,
                ['true'],
                ['SSDEV_MODE' => 'project', 'SSDEV_USER_CONFIG_DIR' => $staging]
            );
            self::assertSame(1, $unreadableResult['status']);
            self::assertStringContainsString('cannot access ' . $staging, $unreadableResult['stderr']);
        } finally {
            @chmod($unreadable, 0700);
        }
    }

    /**
     * Verify destinations overlapping protected paths are refused, including dotted homes.
     *
     * @return void
     */
    public function testRejectsProtectedDestinationOverlap(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");

        $result = $this->runBridge(
            $fixture,
            ['true'],
            ['SSDEV_MODE' => 'project', 'HOME' => $fixture['project'] . '/.']
        );

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('refusing to write agent configuration inside or above', $result['stderr']);
        self::assertFileDoesNotExist($fixture['project'] . '/.pi/agent/AGENTS.md');
    }

    /**
     * Verify a usable original HOME is preserved for the executed target.
     *
     * @param string $suffix HOME suffix to append.
     * @return void
     */
    #[DataProvider('homeSpellings')]
    public function testPreservesUsableHomeForTargetCommand(string $suffix): void
    {
        $fixture = $this->fixture();
        $home = $fixture['home'] . $suffix;

        $result = $this->runBridge(
            $fixture,
            ['sh', '-c', 'printf %s "$HOME"'],
            ['HOME' => $home, 'SSDEV_MODE' => 'unknown']
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($home, $result['stdout']);
    }

    /**
     * Verify an unusable HOME falls back, is exported, and receives configuration and context.
     *
     * @return void
     */
    public function testFallsBackHomeAndExportsFallback(): void
    {
        $fixture = $this->fixture();
        $this->writeInstructions($fixture, 'pi', 'project', "project only\n");

        $result = $this->runBridge(
            $fixture,
            ['sh', '-c', 'printf %s "$HOME"'],
            [
                'HOME' => $fixture['directory'] . '/missing-home',
                'SSDEV_MODE' => 'project',
            ]
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($fixture['fallback'], $result['stdout']);
        self::assertSame(
            "project only\n",
            file_get_contents($this->nativeFile($fixture['fallback'], 'pi'))
        );
    }

    /**
     * Verify startup fails when no writable home fallback exists.
     *
     * @return void
     */
    public function testFailsWhenNoWritableHomeExists(): void
    {
        $fixture = $this->fixture();

        $result = $this->runBridge(
            $fixture,
            ['true'],
            ['HOME' => $fixture['directory'] . '/missing-home', 'SSDEV_MODE' => 'project'],
            ['fallbackHome' => $fixture['directory'] . '/missing-fallback']
        );

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('no writable home directory for pi', $result['stderr']);
    }

    /**
     * Verify signals sent to the entrypoint reach the executed target.
     *
     * @return void
     */
    public function testDeliversSignalToExecutedTargetAndPreservesHandledExitStatus(): void
    {
        $fixture = $this->fixture();
        $pidFile = $fixture['directory'] . '/child.pid';
        $exitFile = $fixture['directory'] . '/child-exit';
        $environment = $fixture['env'];
        $environment['SSDEV_USER_CONFIG_DIR'] = $fixture['directory'] . '/missing-source';
        $environment['SSDEV_TEST_PID_FILE'] = $pidFile;
        $environment['SSDEV_TEST_EXIT_FILE'] = $exitFile;
        [$process, $pid] = $this->startProcess(
            [PHP_BINARY, __DIR__ . '/../bin/agent-entrypoint.php', $fixture['sleeper']],
            $environment,
            $fixture['project']
        );
        $childPid = null;
        try {
            $this->waitForFile($pidFile, 'child did not start');
            $childPid = (int) file_get_contents($pidFile);
            self::assertSame($pid, $childPid);
            proc_terminate($process, SIGTERM);
            $exit = $this->waitForExit($process);
            self::assertSame(42, $exit['status']);
            self::assertNull($exit['signal']);
            self::assertSame('SIGTERM', file_get_contents($exitFile));
        } finally {
            if ($childPid !== null) {
                $this->killProcess($childPid);
            }
            $this->terminateProcess($process);
        }
    }

    /**
     * Verify the baked shell shim is thin and the JavaScript utility is removed.
     *
     * @return void
     */
    public function testBakedEntrypointIsThinShellShimAndJavaScriptUtilityIsRemoved(): void
    {
        $root = __DIR__ . '/../..';
        $shim = (string) file_get_contents($root . '/docker/agents/agent-entrypoint.sh');
        self::assertStringContainsString('/opt/ssdev/php/bin/agent-entrypoint.php', $shim);
        self::assertDoesNotMatchRegularExpression('/\bnode\b|javascript/i', $shim);
        self::assertFileDoesNotExist($root . '/docker/agents/agent-config-copy.js');

        $dockerfile = (string) file_get_contents($root . '/docker/agents/base.Dockerfile');
        self::assertStringNotContainsString('agent-config-copy', $dockerfile);
        self::assertStringContainsString('COPY php/src /opt/ssdev/php/src', $dockerfile);
        self::assertStringContainsString('COPY php/bin /opt/ssdev/php/bin', $dockerfile);
        self::assertStringContainsString('/opt/ssdev/php/bin/agent-entrypoint.php', $dockerfile);
    }

    /**
     * Run a process and capture its output, signal, and exit status.
     *
     * @param list<string>         $command Executable and arguments.
     * @param array<string,string> $env     Process environment.
     * @param string               $input   Data supplied to the process STDIN.
     * @param string|null          $cwd     Process working directory.
     * @return array{status: int|null, signal: int|null, stdout: string, stderr: string} Process result.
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
        $deadline = microtime(true) + 5.0;
        do {
            $status = proc_get_status($process);
            if (!$status['running']) {
                break;
            }
            if (microtime(true) >= $deadline) {
                proc_terminate($process, 9);
                self::fail('process did not exit before timeout');
            }
            usleep(10000);
        } while (true);
        proc_close($process);
        return [
            'status' => $status['signaled'] ? null : $status['exitcode'],
            'signal' => $status['signaled'] ? $status['termsig'] : null,
            'stdout' => $stdout === false ? '' : $stdout,
            'stderr' => $stderr === false ? '' : $stderr,
        ];
    }

    /**
     * Start a process with ignored standard streams.
     *
     * @param list<string>         $command Executable and arguments.
     * @param array<string,string> $env     Process environment.
     * @param string|null          $cwd     Process working directory.
     * @return array{0: resource, 1: int} Process resource and PID.
     */
    private function startProcess(array $command, array $env, ?string $cwd = null): array
    {
        $pipes = [];
        $process = proc_open(
            $command,
            [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes,
            $cwd,
            $env
        );
        self::assertIsResource($process);
        $status = proc_get_status($process);
        return [$process, $status['pid']];
    }

    /**
     * Wait for a process to exit and return its status and signal.
     *
     * @param resource $process Process resource.
     * @param float    $timeout Seconds to wait.
     * @return array{status: int|null, signal: int|null} Exit status and signal.
     */
    private function waitForExit($process, float $timeout = 5.0): array
    {
        $deadline = microtime(true) + $timeout;
        while (true) {
            $status = proc_get_status($process);
            if (!$status['running']) {
                $result = [
                    'status' => $status['signaled'] ? null : $status['exitcode'],
                    'signal' => $status['signaled'] ? $status['termsig'] : null,
                ];
                proc_close($process);
                return $result;
            }
            if (microtime(true) >= $deadline) {
                proc_terminate($process, 9);
                proc_close($process);
                self::fail('process did not exit before timeout');
            }
            usleep(10000);
        }
    }

    /**
     * Wait for a file to exist.
     *
     * @param string $path    File path.
     * @param string $message Failure message.
     * @param float  $timeout Seconds to wait.
     * @return void
     */
    private function waitForFile(string $path, string $message, float $timeout = 2.0): void
    {
        $deadline = microtime(true) + $timeout;
        while (!file_exists($path)) {
            if (microtime(true) >= $deadline) {
                self::fail($message);
            }
            usleep(20000);
        }
    }

    /**
     * Send a signal to a process, ignoring already exited processes.
     *
     * @param int $pid    Process ID.
     * @param int $signal Signal number.
     * @return void
     */
    private function killProcess(int $pid, int $signal = 9): void
    {
        if (function_exists('posix_kill')) {
            @posix_kill($pid, $signal);
        }
    }

    /**
     * Terminate a still-running process resource.
     *
     * @param resource $process Process resource.
     * @return void
     */
    private function terminateProcess($process): void
    {
        if (!is_resource($process)) {
            return;
        }
        $status = proc_get_status($process);
        if ($status['running']) {
            proc_terminate($process, 9);
        }
        proc_close($process);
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
