<?php

namespace Ssdev\Tests;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Verifies the container-internal ssdev command proxy and its executable entry point.
 */
final class ContainerProxyTest extends TestCase
{
    /** @var list<string> */
    private array $directories = [];

    /** @var string Proxy executable path. */
    private string $proxy = __DIR__ . '/../bin/container-proxy.php';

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
     * Create a proxy fixture with application, module, and fake command directories.
     *
     * @param string $mode Agent mode, project or module.
     * @return array<string, mixed> Fixture paths and environment.
     */
    private function fixture(string $mode = 'project'): array
    {
        $directory = $this->createDirectory('ssdev-agent-proxy');
        $directory = realpath($directory) ?: $directory;
        $appDir = $directory . '/app';
        $moduleDir = $directory . '/module';
        $bin = $directory . '/bin';
        foreach ([$appDir, $moduleDir, $bin] as $folder) {
            mkdir($folder, 0777, true);
        }
        $record = $directory . '/record.json';
        $updateRecord = $directory . '/update-record.json';
        $this->writeExecutable($bin . '/record', implode("\n", [
            '#!/usr/bin/env php',
            '<?php',
            '$input = getenv("SSDEV_TEST_READ_STDIN") === "1" ? stream_get_contents(STDIN) : "";',
            'file_put_contents(getenv("SSDEV_TEST_RECORD"), json_encode([',
            '    "args" => array_slice($argv, 1),',
            '    "cwd" => getcwd(),',
            '    "input" => $input,',
            '    "value" => getenv("SSDEV_TEST_VALUE"),',
            ']));',
            'fwrite(STDOUT, "child stdout" . $input);',
            'fwrite(STDERR, "child stderr");',
            '$signal = getenv("SSDEV_TEST_SIGNAL");',
            'if ($signal) {',
            '    posix_kill(getmypid(), constant($signal));',
            '    usleep(100000);',
            '}',
            'exit((int) (getenv("SSDEV_TEST_EXIT") ?: 0));',
            '',
        ]));
        $this->writeExecutable($bin . '/sleeper', implode("\n", [
            '#!/usr/bin/env php',
            '<?php',
            'file_put_contents(getenv("SSDEV_TEST_PID_FILE"), (string) getmypid());',
            'pcntl_async_signals(true);',
            '$handler = function (int $signal): void {',
            '    $names = [SIGINT => "SIGINT", SIGTERM => "SIGTERM", SIGHUP => "SIGHUP"];',
            '    file_put_contents(getenv("SSDEV_TEST_EXIT_FILE"), $names[$signal]);',
            '    exit((int) (getenv("SSDEV_TEST_SIGNAL_EXIT") ?: 0));',
            '};',
            'foreach ([SIGINT, SIGTERM, SIGHUP] as $signal) {',
            '    pcntl_signal($signal, $handler);',
            '}',
            'while (true) {',
            '    pcntl_signal_dispatch();',
            '    usleep(10000);',
            '}',
            '',
        ]));
        $this->writeExecutable($bin . '/ssdev-update-module-deps', implode("\n", [
            '#!/usr/bin/env php',
            '<?php',
            'file_put_contents(getenv("SSDEV_TEST_UPDATE_RECORD"), json_encode([',
            '    "args" => array_slice($argv, 1),',
            '    "cwd" => getcwd(),',
            '    "mode" => getenv("SSDEV_MODE"),',
            ']));',
            'fwrite(STDOUT, "updater stdout");',
            'fwrite(STDERR, "updater stderr");',
            'exit((int) (getenv("SSDEV_TEST_UPDATE_EXIT") ?: 0));',
            '',
        ]));
        $inherited = getenv();
        self::assertIsArray($inherited);
        return [
            'directory' => $directory,
            'appDir' => $appDir,
            'moduleDir' => $moduleDir,
            'bin' => $bin,
            'callerDir' => $mode === 'module' ? $moduleDir : $appDir,
            'record' => $record,
            'updateRecord' => $updateRecord,
            'env' => array_merge($inherited, [
                'PATH' => $bin . PATH_SEPARATOR . ($inherited['PATH'] ?? ''),
                'SSDEV_MODE' => $mode,
                'SSDEV_PROJECT_DIR' => $mode === 'module' ? $moduleDir : $appDir,
                'SSDEV_APP_DIR' => $appDir,
                'SSDEV_APP_URL' => 'http://host',
                'SSDEV_MODULE_MODE' => $mode === 'module' ? '1' : '0',
                'SSDEV_TEST_RECORD' => $record,
                'SSDEV_TEST_UPDATE_RECORD' => $updateRecord,
                'SSDEV_TEST_VALUE' => 'value with spaces',
            ]),
        ];
    }

    /**
     * Build a temporary installed helper tree with a fake updater beside the proxy.
     *
     * @param array<string, mixed> $fixture Fixture paths and environment.
     * @return string Installed proxy executable path.
     */
    private function installedProxy(array $fixture): string
    {
        $root = $fixture['directory'] . '/installed';
        mkdir($root . '/php/src', 0777, true);
        mkdir($root . '/php/bin', 0777, true);
        copy(__DIR__ . '/../src/ContainerProxy.php', $root . '/php/src/ContainerProxy.php');
        copy(__DIR__ . '/../bin/container-proxy.php', $root . '/php/bin/container-proxy.php');
        chmod($root . '/php/bin/container-proxy.php', 0755);
        $updater = $root . '/php/bin/module-dependency-updater.php';
        copy($fixture['bin'] . '/ssdev-update-module-deps', $updater);
        chmod($updater, 0755);
        $proxy = $root . '/ssdev';
        symlink($root . '/php/bin/container-proxy.php', $proxy);
        return $proxy;
    }

    /**
     * Run the proxy executable and capture its result.
     *
     * @param string                    $proxy     Proxy executable path.
     * @param array<string, mixed>      $fixture   Fixture paths and environment.
     * @param list<string>              $arguments Proxy arguments.
     * @param string|null               $cwd       Caller working directory.
     * @param array<string,string>|null $env       Process environment.
     * @param string                    $input     Data supplied to STDIN.
     * @return array{status: int|null, signal: int|null, stdout: string, stderr: string} Process result.
     */
    private function runProxy(
        string $proxy,
        array $fixture,
        array $arguments,
        ?string $cwd = null,
        ?array $env = null,
        string $input = ''
    ): array {
        return $this->runProcess(
            [PHP_BINARY, $proxy, ...$arguments],
            $env ?? $fixture['env'],
            $input,
            $cwd ?? $fixture['callerDir']
        );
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
     * Read a JSON record written by a fixture command.
     *
     * @param string $path Record path.
     * @return array<string, mixed> Decoded record.
     */
    private function recorded(string $path): array
    {
        $record = json_decode((string) file_get_contents($path), true);
        self::assertIsArray($record);
        return $record;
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

    /**
     * Provide agent modes for local execution tests.
     *
     * @return array<string, array{0: string}> Mode fixtures.
     */
    public static function modes(): array
    {
        return [
            'project' => ['project'],
            'module' => ['module'],
        ];
    }

    /**
     * Provide execution prefixes that support the optional host alias.
     *
     * @return array<string, array{0: list<string>}> Execution prefixes.
     */
    public static function executionPrefixes(): array
    {
        return [
            'exec' => [['exec']],
            'run host' => [['run', 'host']],
            'exec host' => [['exec', 'host']],
        ];
    }

    /**
     * Provide signals delivered to the executed process.
     *
     * @return array<string, array{0: string}> Signal fixtures.
     */
    public static function signals(): array
    {
        return [
            'SIGINT' => ['SIGINT'],
            'SIGTERM' => ['SIGTERM'],
            'SIGHUP' => ['SIGHUP'],
        ];
    }

    /**
     * Provide unsupported command names.
     *
     * @return array<string, array{0: string}> Command fixtures.
     */
    public static function unsupportedCommands(): array
    {
        return [
            'up' => ['up'],
            'serve' => ['serve'],
            'down' => ['down'],
            'build' => ['build'],
            'pull' => ['pull'],
            'unknown' => ['unknown'],
        ];
    }

    /**
     * Provide missing or invalid argument combinations.
     *
     * @return array<string, array{0: list<string>}> Argument fixtures.
     */
    public static function invalidArguments(): array
    {
        return [
            'no arguments' => [[]],
            'run without command' => [['run']],
            'exec without command' => [['exec', '--']],
            'host without separator' => [['run', 'host']],
            'url with argument' => [['url', 'extra']],
            'help option with argument' => [['--help', 'extra']],
            'help with argument' => [['help', 'extra']],
            'update-module-deps with argument' => [['update-module-deps', 'extra']],
        ];
    }

    /**
     * Provide invalid module environment markers.
     *
     * @return array<string, array{0: string, 1: string, 2: string}> Drift fixtures.
     */
    public static function driftedModuleEnvironment(): array
    {
        return [
            'module marker disabled' => ['module', '0', 'SSDEV_MODULE_MODE'],
            'project marker enabled' => ['project', '1', 'only available in module mode'],
        ];
    }

    /**
     * Verify local execution in the application directory for both modes.
     *
     * @param string $mode Agent mode.
     * @return void
     */
    #[DataProvider('modes')]
    public function testExecutesLocallyInApplicationDirectory(string $mode): void
    {
        $fixture = $this->fixture($mode);
        $result = $this->runProxy($this->proxy, $fixture, [
            'run',
            '--',
            'record',
            'argument with spaces',
            ';$HOME',
            '*',
            '"quoted"',
            '--',
        ]);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertNull($result['signal']);
        self::assertSame([
            'args' => ['argument with spaces', ';$HOME', '*', '"quoted"', '--'],
            'cwd' => $fixture['appDir'],
            'input' => '',
            'value' => 'value with spaces',
        ], $this->recorded($fixture['record']));
        self::assertSame('child stdout', $result['stdout']);
        self::assertSame('child stderr', $result['stderr']);
    }

    /**
     * Verify the child cwd and PWD align in module mode without changing ssdev variables.
     *
     * @return void
     */
    public function testAlignsChildCwdAndPwdInModuleMode(): void
    {
        $fixture = $this->fixture('module');
        $fixture['env']['PWD'] = $fixture['moduleDir'];
        $code = 'echo json_encode(['
            . '"cwd" => getcwd(), '
            . '"pwd" => getenv("PWD"), '
            . '"project" => getenv("SSDEV_PROJECT_DIR")]);';
        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', PHP_BINARY, '-r', $code]);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame([
            'cwd' => $fixture['appDir'],
            'pwd' => $fixture['appDir'],
            'project' => $fixture['moduleDir'],
        ], json_decode($result['stdout'], true));
    }

    /**
     * Verify relative application directories ignore CDPATH.
     *
     * @return void
     */
    public function testIgnoresCdpathForRelativeApplicationDirectory(): void
    {
        $fixture = $this->fixture();
        $cdpath = $fixture['directory'] . '/cdpath';
        mkdir($cdpath . '/app', 0777, true);
        $fixture['env']['SSDEV_APP_DIR'] = 'app';
        $fixture['env']['CDPATH'] = $cdpath;
        $code = 'echo json_encode(["cwd" => getcwd(), "pwd" => getenv("PWD")]);';
        $result = $this->runProxy(
            $this->proxy,
            $fixture,
            ['exec', '--', PHP_BINARY, '-r', $code],
            $fixture['directory']
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame([
            'cwd' => $fixture['appDir'],
            'pwd' => $fixture['appDir'],
        ], json_decode($result['stdout'], true));
    }

    /**
     * Verify supported execution forms leave the caller directory unchanged.
     *
     * @param list<string> $prefix Execution prefix.
     * @return void
     */
    #[DataProvider('executionPrefixes')]
    public function testSupportsExecutionFormsWithoutChangingCallerDirectory(array $prefix): void
    {
        $fixture = $this->fixture('module');
        $env = $fixture['env'];
        $env['SSDEV_TEST_PHP'] = PHP_BINARY;
        $env['SSDEV_TEST_PROXY'] = $this->proxy;
        $env['SSDEV_TEST_CALLER'] = $fixture['callerDir'];
        $script = '"$SSDEV_TEST_PHP" "$SSDEV_TEST_PROXY" "$@"' . "\n"
            . 'test "$PWD" = "$SSDEV_TEST_CALLER"';
        $result = $this->runProcess(
            ['sh', '-c', $script, 'sh', ...$prefix, '--', 'record'],
            $env,
            '',
            $fixture['callerDir']
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($fixture['appDir'], $this->recorded($fixture['record'])['cwd']);
    }

    /**
     * Verify standard input and output are forwarded without a shell.
     *
     * @return void
     */
    public function testForwardsStandardInputAndOutputWithoutShell(): void
    {
        $fixture = $this->fixture();
        $fixture['env']['SSDEV_TEST_READ_STDIN'] = '1';
        $result = $this->runProxy(
            $this->proxy,
            $fixture,
            ['exec', '--', 'record'],
            null,
            null,
            "input with spaces\n"
        );

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame("input with spaces\n", $this->recorded($fixture['record'])['input']);
        self::assertSame("child stdoutinput with spaces\n", $result['stdout']);
    }

    /**
     * Verify the executed command exit status is propagated.
     *
     * @return void
     */
    public function testPropagatesExecutedCommandExitStatus(): void
    {
        $fixture = $this->fixture();
        $fixture['env']['SSDEV_TEST_EXIT'] = '23';

        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', 'record']);

        self::assertSame(23, $result['status']);
        self::assertNull($result['signal']);
    }

    /**
     * Verify the executed command signal is propagated.
     *
     * @return void
     */
    public function testPropagatesExecutedCommandSignal(): void
    {
        $fixture = $this->fixture();
        $fixture['env']['SSDEV_TEST_SIGNAL'] = 'SIGTERM';

        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', 'record']);

        self::assertNull($result['status']);
        self::assertSame(SIGTERM, $result['signal']);
    }

    /**
     * Verify signals sent to the proxy reach the executed process because it replaces the proxy.
     *
     * @param string $signal Signal name.
     * @return void
     */
    #[DataProvider('signals')]
    public function testDeliversSignalSentToExecutedProcess(string $signal): void
    {
        $fixture = $this->fixture();
        $pidFile = $fixture['directory'] . '/child.pid';
        $exitFile = $fixture['directory'] . '/child-exit';
        $fixture['env']['SSDEV_TEST_PID_FILE'] = $pidFile;
        $fixture['env']['SSDEV_TEST_EXIT_FILE'] = $exitFile;
        [$process, $proxyPid] = $this->startProcess(
            [PHP_BINARY, $this->proxy, 'exec', '--', 'sleeper'],
            $fixture['env'],
            $fixture['callerDir']
        );
        $childPid = null;
        try {
            $this->waitForFile($pidFile, 'child did not start');
            $childPid = (int) file_get_contents($pidFile);
            self::assertSame($proxyPid, $childPid);
            proc_terminate($process, (int) constant($signal));
            $exit = $this->waitForExit($process);
            self::assertSame(0, $exit['status']);
            $this->waitForFile($exitFile, 'child did not receive ' . $signal, 1.0);
            self::assertSame($signal, file_get_contents($exitFile));
        } finally {
            if ($childPid !== null) {
                $this->killProcess($childPid);
            }
            $this->terminateProcess($process);
        }
    }

    /**
     * Verify the child exit status is preserved when it handles SIGTERM.
     *
     * @return void
     */
    public function testPreservesChildExitStatusWhenItHandlesSigterm(): void
    {
        $fixture = $this->fixture();
        $pidFile = $fixture['directory'] . '/child.pid';
        $exitFile = $fixture['directory'] . '/child-exit';
        $fixture['env']['SSDEV_TEST_PID_FILE'] = $pidFile;
        $fixture['env']['SSDEV_TEST_EXIT_FILE'] = $exitFile;
        $fixture['env']['SSDEV_TEST_SIGNAL_EXIT'] = '42';
        [$process, $proxyPid] = $this->startProcess(
            [PHP_BINARY, $this->proxy, 'exec', '--', 'sleeper'],
            $fixture['env'],
            $fixture['callerDir']
        );
        $childPid = null;
        try {
            $this->waitForFile($pidFile, 'child did not start');
            $childPid = (int) file_get_contents($pidFile);
            self::assertSame($proxyPid, $childPid);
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
     * Verify SIGPIPE from a closed output pipeline is propagated without delay.
     *
     * @return void
     */
    public function testPropagatesSigpipeFromClosedOutputPipeline(): void
    {
        $fixture = $this->fixture();
        $pipes = [];
        $process = proc_open(
            [PHP_BINARY, $this->proxy, 'exec', '--', 'yes', 'x'],
            [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes,
            $fixture['callerDir'],
            $fixture['env']
        );
        self::assertIsResource($process);
        $started = microtime(true);
        try {
            $output = fread($pipes[1], 1);
            self::assertNotFalse($output);
            fclose($pipes[1]);
            $status = $this->waitForExit($process);
            $elapsed = microtime(true) - $started;
            self::assertNull($status['status']);
            self::assertSame(SIGPIPE, $status['signal']);
            self::assertLessThan(1.0, $elapsed);
        } finally {
            if (isset($pipes[1]) && is_resource($pipes[1])) {
                fclose($pipes[1]);
            }
            if (isset($pipes[2]) && is_resource($pipes[2])) {
                fclose($pipes[2]);
            }
            $this->terminateProcess($process);
        }
    }

    /**
     * Verify missing commands report status 127.
     *
     * @return void
     */
    public function testReportsCommandsThatCannotBeFound(): void
    {
        $fixture = $this->fixture();
        $result = $this->runProxy($this->proxy, $fixture, [
            'exec',
            '--',
            'ssdev-command-that-does-not-exist',
        ]);

        self::assertSame(127, $result['status']);
        self::assertStringContainsString('ssdev-command-that-does-not-exist', $result['stderr']);
    }

    /**
     * Verify executable scripts with a missing interpreter report status 127.
     *
     * @return void
     */
    public function testReturns127ForMissingInterpreter(): void
    {
        $fixture = $this->fixture();
        $this->writeExecutable($fixture['appDir'] . '/missing-interpreter', "#!/nonexistent/php\n");

        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', './missing-interpreter']);

        self::assertSame(127, $result['status'], $result['stderr']);
        self::assertStringContainsString('missing-interpreter', $result['stderr']);
    }

    /**
     * Verify non-executable commands report status 126.
     *
     * @return void
     */
    public function testReturns126ForNonExecutableCommand(): void
    {
        $fixture = $this->fixture();
        file_put_contents($fixture['appDir'] . '/not-executable', '');

        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', './not-executable']);

        self::assertSame(126, $result['status']);
        self::assertStringContainsString('not-executable', $result['stderr']);
    }

    /**
     * Verify relative commands resolve from the application directory.
     *
     * @return void
     */
    public function testResolvesRelativeCommandsFromApplicationDirectory(): void
    {
        $fixture = $this->fixture();
        $binDir = $fixture['appDir'] . '/vendor/bin';
        mkdir($binDir, 0777, true);
        $this->writeExecutable(
            $binDir . '/phpunit',
            "#!/bin/sh\ntest \"\$PWD\" = \"\$SSDEV_APP_DIR\"\n"
        );

        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', 'vendor/bin/phpunit']);

        self::assertSame(0, $result['status'], $result['stderr']);
    }

    /**
     * Verify option-like command names are accepted after the separator.
     *
     * @return void
     */
    public function testAllowsOptionLikeCommandNamesAfterSeparator(): void
    {
        $fixture = $this->fixture();
        $this->writeExecutable($fixture['bin'] . '/--help', "#!/bin/sh\nexit 0\n");

        $result = $this->runProxy($this->proxy, $fixture, ['run', '--', '--help']);

        self::assertSame(0, $result['status'], $result['stderr']);
    }

    /**
     * Verify module dependency updates delegate to the existing updater executable.
     *
     * @return void
     */
    public function testDelegatesModuleDependencyUpdates(): void
    {
        $fixture = $this->fixture('module');
        $fixture['env']['SSDEV_TEST_UPDATE_EXIT'] = '17';
        $proxy = $this->installedProxy($fixture);

        $result = $this->runProxy($proxy, $fixture, ['update-module-deps']);

        self::assertSame(17, $result['status']);
        self::assertSame('updater stdout', $result['stdout']);
        self::assertSame('updater stderr', $result['stderr']);
        self::assertSame([
            'args' => [],
            'cwd' => $fixture['moduleDir'],
            'mode' => 'module',
        ], $this->recorded($fixture['updateRecord']));
    }

    /**
     * Verify updates preserve a different caller directory.
     *
     * @return void
     */
    public function testDelegatesUpdatesFromDifferentCallerDirectory(): void
    {
        $fixture = $this->fixture('module');
        $proxy = $this->installedProxy($fixture);

        $result = $this->runProxy($proxy, $fixture, ['update-module-deps'], $fixture['appDir']);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertSame($fixture['appDir'], $this->recorded($fixture['updateRecord'])['cwd']);
    }

    /**
     * Verify the updater is resolved beside the installed proxy instead of PATH.
     *
     * @return void
     */
    public function testUsesUpdaterBesideInstalledProxyInsteadOfPath(): void
    {
        $fixture = $this->fixture('module');
        $proxy = $this->installedProxy($fixture);
        $fixture['env']['PATH'] = implode(PATH_SEPARATOR, [
            dirname(PHP_BINARY),
            '/usr/bin',
            '/bin',
        ]);

        $result = $this->runProxy($proxy, $fixture, ['update-module-deps']);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertFileExists($fixture['updateRecord']);
    }

    /**
     * Verify a missing updater is reported without delegating.
     *
     * @return void
     */
    public function testRejectsMissingUpdater(): void
    {
        $fixture = $this->fixture('module');
        $proxy = $this->installedProxy($fixture);
        unlink($fixture['directory'] . '/installed/php/bin/module-dependency-updater.php');

        $result = $this->runProxy($proxy, $fixture, ['update-module-deps']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('updater is not available', $result['stderr']);
        self::assertFileDoesNotExist($fixture['updateRecord']);
    }

    /**
     * Verify drifted module environment markers are rejected.
     *
     * @param string $mode    Agent mode.
     * @param string $marker  SSDEV_MODULE_MODE value.
     * @param string $message Expected error fragment.
     * @return void
     */
    #[DataProvider('driftedModuleEnvironment')]
    public function testRejectsDriftedModuleEnvironment(string $mode, string $marker, string $message): void
    {
        $fixture = $this->fixture($mode);
        $fixture['env']['SSDEV_MODULE_MODE'] = $marker;

        $result = $this->runProxy($this->proxy, $fixture, ['update-module-deps']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString($message, $result['stderr']);
        self::assertFileDoesNotExist($fixture['updateRecord']);
    }

    /**
     * Verify module dependency updates are rejected in project mode.
     *
     * @return void
     */
    public function testRejectsModuleDependencyUpdatesInProjectMode(): void
    {
        $fixture = $this->fixture('project');

        $result = $this->runProxy($this->proxy, $fixture, ['update-module-deps']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString('only available in module mode', $result['stderr']);
        self::assertFileDoesNotExist($fixture['updateRecord']);
    }

    /**
     * Verify url prints only the internal application URL.
     *
     * @return void
     */
    public function testPrintsOnlyInternalApplicationUrl(): void
    {
        $fixture = $this->fixture();

        $result = $this->runProxy($this->proxy, $fixture, ['url']);

        self::assertSame(0, $result['status']);
        self::assertSame("http://host\n", $result['stdout']);
        self::assertSame('', $result['stderr']);
    }

    /**
     * Verify module URLs with ports and paths are preserved.
     *
     * @return void
     */
    public function testPreservesModuleUrlWithPortAndPath(): void
    {
        $fixture = $this->fixture('module');
        $fixture['env']['SSDEV_APP_URL'] = 'http://host:8080/base';

        $result = $this->runProxy($this->proxy, $fixture, ['url']);

        self::assertSame(0, $result['status']);
        self::assertSame("http://host:8080/base\n", $result['stdout']);
    }

    /**
     * Verify unsupported commands are rejected.
     *
     * @param string $name Command name.
     * @return void
     */
    #[DataProvider('unsupportedCommands')]
    public function testRejectsUnsupportedCommands(string $name): void
    {
        $fixture = $this->fixture();

        $result = $this->runProxy($this->proxy, $fixture, [$name]);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString(
            "The command 'ssdev {$name}' is not available inside an ssdev agent container",
            $result['stderr']
        );
    }

    /**
     * Verify execution in another service is rejected with and without a separator.
     *
     * @return void
     */
    public function testRejectsExecutionInAnotherService(): void
    {
        $fixture = $this->fixture();
        $result = $this->runProxy($this->proxy, $fixture, ['exec', 'database', '--', 'mysql']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString("the service 'database' is not available", $result['stderr']);

        $withoutSeparator = $this->runProxy($this->proxy, $fixture, ['exec', 'database', 'mysql']);
        self::assertSame(1, $withoutSeparator['status']);
        self::assertStringContainsString("the service 'database' is not available", $withoutSeparator['stderr']);
    }

    /**
     * Verify a repeated host alias reports a missing separator.
     *
     * @return void
     */
    public function testReportsRepeatedHostAliasAsMissingSeparator(): void
    {
        $fixture = $this->fixture();

        $result = $this->runProxy($this->proxy, $fixture, ['run', 'host', 'host', '--', 'true']);

        self::assertSame(1, $result['status']);
        self::assertStringContainsString("expected '--' immediately after the host alias", $result['stderr']);
    }

    /**
     * Verify missing or invalid arguments are rejected.
     *
     * @param list<string> $arguments Proxy arguments.
     * @return void
     */
    #[DataProvider('invalidArguments')]
    public function testRejectsMissingOrInvalidArguments(array $arguments): void
    {
        $fixture = $this->fixture();

        $result = $this->runProxy($this->proxy, $fixture, $arguments);

        self::assertSame(1, $result['status']);
        self::assertNotSame('', $result['stderr']);
    }

    /**
     * Verify invalid execution configuration is rejected.
     *
     * @return void
     */
    public function testRejectsInvalidExecutionConfiguration(): void
    {
        $fixture = $this->fixture();
        unset($fixture['env']['SSDEV_APP_DIR']);
        $missing = $this->runProxy($this->proxy, $fixture, ['exec', '--', 'record']);
        self::assertSame(1, $missing['status']);
        self::assertStringContainsString('SSDEV_APP_DIR', $missing['stderr']);

        $fixture['env']['SSDEV_APP_DIR'] = $fixture['directory'] . '/missing';
        self::assertSame(1, $this->runProxy($this->proxy, $fixture, ['exec', '--', 'record'])['status']);

        $fixture['env']['SSDEV_APP_DIR'] = $fixture['appDir'];
        $fixture['env']['SSDEV_MODE'] = 'invalid';
        $result = $this->runProxy($this->proxy, $fixture, ['exec', '--', 'record']);
        self::assertSame(1, $result['status']);
        self::assertStringContainsString('SSDEV_MODE', $result['stderr']);
        self::assertSame(1, $this->runProxy($this->proxy, $fixture, ['url'])['status']);
        self::assertSame(1, $this->runProxy($this->proxy, $fixture, ['--help'])['status']);

        unset($fixture['env']['SSDEV_MODE']);
        self::assertSame(1, $this->runProxy($this->proxy, $fixture, ['url'])['status']);
        self::assertSame(1, $this->runProxy($this->proxy, $fixture, ['--help'])['status']);
    }

    /**
     * Verify missing or malformed application URLs are rejected.
     *
     * @return void
     */
    public function testRejectsMissingOrMalformedApplicationUrls(): void
    {
        $fixture = $this->fixture();
        unset($fixture['env']['SSDEV_APP_URL']);
        self::assertSame(1, $this->runProxy($this->proxy, $fixture, ['url'])['status']);

        $fixture['env']['SSDEV_APP_URL'] = 'not a URL';
        $result = $this->runProxy($this->proxy, $fixture, ['url']);
        self::assertSame(1, $result['status']);
        self::assertStringContainsString('SSDEV_APP_URL', $result['stderr']);

        $fixture['env']['SSDEV_APP_URL'] = 'ftp://host';
        $nonHttp = $this->runProxy($this->proxy, $fixture, ['url']);
        self::assertSame(1, $nonHttp['status']);
        self::assertStringContainsString('HTTP(S)', $nonHttp['stderr']);
    }

    /**
     * Verify help describes the container-local execution context.
     *
     * @return void
     */
    public function testHelpDescribesContainerLocalExecutionContext(): void
    {
        $fixture = $this->fixture();

        $result = $this->runProxy($this->proxy, $fixture, ['--help']);

        self::assertSame(0, $result['status']);
        self::assertStringContainsString('current agent container', $result['stdout']);
        self::assertStringContainsString('SSDEV_APP_DIR', $result['stdout']);
        self::assertStringContainsString('update-module-deps', $result['stdout']);
        self::assertStringContainsString('No Docker', $result['stdout']);
    }

    /**
     * Verify the executable works through the installed helper symlink path.
     *
     * @return void
     */
    public function testExecutableWorksThroughSymlink(): void
    {
        $fixture = $this->fixture();
        $symlink = $fixture['directory'] . '/ssdev';
        symlink($this->proxy, $symlink);

        $result = $this->runProcess([$symlink, '--help'], $fixture['env'], '', $fixture['callerDir']);

        self::assertSame(0, $result['status'], $result['stderr']);
        self::assertStringContainsString('current agent container', $result['stdout']);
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
}
