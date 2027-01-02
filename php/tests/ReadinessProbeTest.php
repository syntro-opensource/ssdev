<?php

namespace Ssdev\Tests;

use InvalidArgumentException;
use PHPUnit\Framework\TestCase;
use Ssdev\ReadinessProbe;

/**
 * Verifies the container readiness probes and their structured results.
 */
final class ReadinessProbeTest extends TestCase
{
    /**
     * Create a provisioning fixture with all required files and a lock.
     *
     * @return array{0: string, 1: string} Fixture root and lock path.
     */
    private function provisioningFixture(): array
    {
        $root = sys_get_temp_dir() . '/ssdev-readiness-php-' . bin2hex(random_bytes(8));
        mkdir($root . '/vendor', 0777, true);
        foreach (['.ssdev-initialized', '.ssdev-base-composer.json', 'composer.json', 'vendor/autoload.php'] as $file) {
            file_put_contents($root . '/' . $file, "{}\n");
        }
        $lock = $root . '/.ssdev-provision.lock';
        file_put_contents($lock, "lock\n");
        return [$root, $lock];
    }

    /**
     * Remove a temporary provisioning fixture.
     *
     * @param string $root Fixture root directory.
     * @return void
     */
    private function removeFixture(string $root): void
    {
        $entries = [
            '.ssdev-initialized',
            '.ssdev-base-composer.json',
            'composer.json',
            'vendor/autoload.php',
            '.ssdev-provision.lock',
            'vendor',
        ];
        foreach ($entries as $entry) {
            $path = $root . '/' . $entry;
            if (is_file($path) || is_link($path)) {
                @unlink($path);
            }
        }
        @rmdir($root . '/vendor');
        @rmdir($root);
    }

    /**
     * Start a one-shot TCP server in a child PHP process.
     *
     * @param string $response Bytes written after the first client connects.
     * @return array{0: resource, 1: array<int, resource>, 2: int} Process, pipes, and port.
     */
    private function startServer(string $response): array
    {
        $code = <<<'PHP'
$server = stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
if (!$server) {
    fwrite(STDERR, $errstr . "\n");
    exit(1);
}
$name = stream_socket_get_name($server, false);
echo substr(strrchr($name, ':'), 1) . "\n";
flush();
$client = stream_socket_accept($server, 5);
if ($client !== false) {
    fread($client, 1024);
    fwrite($client, RESPONSE);
    fclose($client);
}
fclose($server);
PHP;
        $code = str_replace('RESPONSE', var_export($response, true), $code);
        $pipes = [];
        $process = proc_open([PHP_BINARY, '-r', $code], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        self::assertIsResource($process);
        $portLine = fgets($pipes[1]);
        if ($portLine === false) {
            $error = stream_get_contents($pipes[2]);
            proc_close($process);
            self::fail('Readiness test server failed to start: ' . $error);
        }
        return [$process, $pipes, (int) trim($portLine)];
    }

    /**
     * Stop a child process and close its pipes.
     *
     * @param resource             $process Child process.
     * @param array<int, resource> $pipes   Child process pipes.
     * @return void
     */
    private function stopProcess($process, array $pipes): void
    {
        foreach ($pipes as $pipe) {
            if (is_resource($pipe)) {
                fclose($pipe);
            }
        }
        proc_terminate($process);
        proc_close($process);
    }

    /**
     * Find an ephemeral localhost port that is not listening.
     *
     * @return int Unused port number.
     */
    private function unusedPort(): int
    {
        $server = stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
        self::assertNotFalse($server, $errstr);
        $name = stream_socket_get_name($server, false);
        fclose($server);
        return (int) substr(strrchr($name, ':'), 1);
    }

    /**
     * Start a child process holding an exclusive provisioning lock.
     *
     * @param string $lock Lock file path.
     * @return array{0: resource, 1: array<int, resource>} Process and pipes.
     */
    private function startLockHolder(string $lock): array
    {
        $code = '$lock = fopen($argv[1], "r+");'
            . ' if (!flock($lock, LOCK_EX)) { exit(2); }'
            . ' echo "locked\n"; fflush(STDOUT); sleep(10);';
        $pipes = [];
        $process = proc_open([PHP_BINARY, '-r', $code, $lock], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        self::assertIsResource($process);
        $line = fgets($pipes[1]);
        if ($line === false) {
            $error = stream_get_contents($pipes[2]);
            proc_close($process);
            self::fail('PHP lock holder did not start: ' . $error);
        }
        self::assertSame("locked\n", $line);
        return [$process, $pipes];
    }

    /**
     * Verify HTTP reachability succeeds when the server sends HTTP headers.
     *
     * @return void
     */
    public function testHttpProbeReportsReadyForHttpResponse(): void
    {
        [$process, $pipes, $port] = $this->startServer("HTTP/1.0 200 OK\r\n\r\n");
        try {
            self::assertSame(
                ['output' => 'ready', 'exitCode' => 0],
                ReadinessProbe::http($port)
            );
        } finally {
            $this->stopProcess($process, $pipes);
        }
    }

    /**
     * Verify HTTP reachability rejects non-HTTP responses and refused connections.
     *
     * @return void
     */
    public function testHttpProbeReportsUnavailableForNonHttpOrRefusedConnections(): void
    {
        [$process, $pipes, $port] = $this->startServer("not-http\n");
        try {
            self::assertSame(
                ['output' => 'unavailable', 'exitCode' => 1],
                ReadinessProbe::http($port)
            );
        } finally {
            $this->stopProcess($process, $pipes);
        }

        self::assertSame(
            ['output' => 'unavailable', 'exitCode' => 1],
            ReadinessProbe::http($this->unusedPort())
        );
    }

    /**
     * Verify database reachability succeeds when the database port accepts connections.
     *
     * @return void
     */
    public function testDatabaseProbeReportsReadyForListeningPort(): void
    {
        [$process, $pipes, $port] = $this->startServer('');
        try {
            self::assertSame(
                ['output' => 'ready', 'exitCode' => 0],
                ReadinessProbe::database($port, '127.0.0.1')
            );
        } finally {
            $this->stopProcess($process, $pipes);
        }
    }

    /**
     * Verify database reachability fails when the database port refuses connections.
     *
     * @return void
     */
    public function testDatabaseProbeReportsUnavailableForRefusedConnection(): void
    {
        self::assertSame(
            ['output' => 'unavailable', 'exitCode' => 1],
            ReadinessProbe::database($this->unusedPort(), '127.0.0.1')
        );
    }

    /**
     * Verify provisioning waits while another process holds the exclusive lock.
     *
     * @return void
     */
    public function testProvisioningReportsPendingWhileLockIsHeld(): void
    {
        [$root, $lock] = $this->provisioningFixture();
        [$holder, $pipes] = $this->startLockHolder($lock);
        try {
            self::assertSame(
                ['output' => 'pending', 'exitCode' => 1],
                ReadinessProbe::provisioning($root)
            );
        } finally {
            $this->stopProcess($holder, $pipes);
        }
        try {
            self::assertSame(
                ['output' => 'ready', 'exitCode' => 0],
                ReadinessProbe::provisioning($root)
            );
        } finally {
            $this->removeFixture($root);
        }
    }

    /**
     * Verify a missing base manifest reports incomplete without mutating the volume.
     *
     * @return void
     */
    public function testProvisioningReportsIncompleteWhenBaseManifestIsMissing(): void
    {
        [$root, $lock] = $this->provisioningFixture();
        unlink($root . '/.ssdev-base-composer.json');
        $before = scandir($root);
        try {
            self::assertSame(
                ['output' => 'incomplete', 'exitCode' => 1],
                ReadinessProbe::provisioning($root)
            );
            self::assertSame($before, scandir($root));
            self::assertSame("lock\n", file_get_contents($lock));
        } finally {
            $this->removeFixture($root);
        }
    }

    /**
     * Verify provisioning reports pending before initialization has started.
     *
     * @return void
     */
    public function testProvisioningReportsPendingWhenInitializedMarkerIsMissing(): void
    {
        [$root] = $this->provisioningFixture();
        unlink($root . '/.ssdev-initialized');
        try {
            self::assertSame(
                ['output' => 'pending', 'exitCode' => 1],
                ReadinessProbe::provisioning($root)
            );
        } finally {
            $this->removeFixture($root);
        }
    }

    /**
     * Verify inspection never creates the provisioning lock.
     *
     * @return void
     */
    public function testProvisioningNeverCreatesTheLock(): void
    {
        [$root, $lock] = $this->provisioningFixture();
        unlink($lock);
        try {
            self::assertSame(
                ['output' => 'ready', 'exitCode' => 0],
                ReadinessProbe::provisioning($root)
            );
            self::assertFileDoesNotExist($lock);
        } finally {
            $this->removeFixture($root);
        }
    }

    /**
     * Verify an unreadable lock reports the error outcome.
     *
     * @return void
     */
    public function testProvisioningReportsErrorWhenLockCannotBeOpened(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('Root can read chmod 000 files.');
        }
        [$root, $lock] = $this->provisioningFixture();
        chmod($lock, 0000);
        try {
            self::assertSame(
                ['output' => 'error', 'exitCode' => 3],
                ReadinessProbe::provisioning($root)
            );
            self::assertSame(
                ['output' => 'error', 'exitCode' => 3],
                ReadinessProbe::dispatch(['provisioning', $root])
            );
        } finally {
            chmod($lock, 0644);
            $this->removeFixture($root);
        }
    }

    /**
     * Run the inline entry snippet against the probe class source.
     *
     * @param array<int, string> $arguments Probe arguments.
     * @return array{0: string, 1: int, 2: string} Standard output, exit code, and standard error.
     */
    private function runInlineEntry(array $arguments): array
    {
        $files = [__DIR__ . '/../src/ReadinessProbe.php', __DIR__ . '/../bin/readiness-probe.php'];
        $source = '';
        foreach ($files as $file) {
            $contents = file_get_contents($file);
            self::assertNotFalse($contents);
            $source .= preg_replace('/^<\?php\s*/', '', $contents) . "\n";
        }
        $pipes = [];
        $process = proc_open(
            array_merge([PHP_BINARY, '-r', $source], $arguments),
            [1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes
        );
        self::assertIsResource($process);
        $stdout = stream_get_contents($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $exitCode = proc_close($process);
        return [$stdout, $exitCode, $stderr];
    }

    /**
     * Verify the dispatcher routes probe arguments and preserves output and exit codes.
     *
     * @return void
     */
    public function testDispatchRoutesProbesAndPreservesResults(): void
    {
        [$root, $lock] = $this->provisioningFixture();
        unlink($lock);
        [$process, $pipes, $port] = $this->startServer("HTTP/1.0 204 No Content\r\n\r\n");
        try {
            self::assertSame(
                ['output' => 'ready', 'exitCode' => 0],
                ReadinessProbe::dispatch(['http', (string) $port])
            );
            self::assertSame(
                ['output' => 'ready', 'exitCode' => 0],
                ReadinessProbe::dispatch(['provisioning', $root])
            );
            self::assertSame(
                ['output' => 'unavailable', 'exitCode' => 1],
                ReadinessProbe::dispatch(['http', (string) $this->unusedPort()])
            );
        } finally {
            $this->stopProcess($process, $pipes);
            $this->removeFixture($root);
        }

        $this->expectException(InvalidArgumentException::class);
        ReadinessProbe::dispatch(['unknown']);
    }
    /**
     * Verify the inline entry snippet prints the exact output and exits with the probe status.
     *
     * @return void
     */
    public function testInlineEntryPrintsOutputAndExitsWithProbeStatus(): void
    {
        [$root] = $this->provisioningFixture();
        unlink($root . '/.ssdev-base-composer.json');
        try {
            self::assertSame(['incomplete', 1, ''], $this->runInlineEntry(['provisioning', $root]));
            file_put_contents($root . '/.ssdev-base-composer.json', "{}\n");
            self::assertSame(['ready', 0, ''], $this->runInlineEntry(['provisioning', $root]));
        } finally {
            $this->removeFixture($root);
        }
    }
}
