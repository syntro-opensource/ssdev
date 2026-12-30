<?php

namespace Ssdev;

use InvalidArgumentException;

/**
 * Read-only readiness probes executed inside ssdev containers.
 *
 * Each probe returns a structured result with the exact output string and exit
 * code expected by the host readiness evaluator.
 */
final class ReadinessProbe
{
    public const DEFAULT_ROOT = '/var/www/html';

    /**
     * Check that a webserver answers HTTP on localhost.
     *
     * @param int $port Webserver port inside the container.
     * @return array{output: string, exitCode: int} Probe result.
     */
    public static function http(int $port): array
    {
        $socket = @fsockopen('127.0.0.1', $port, $errorNumber, $errorMessage, 1);
        if (!$socket) {
            return ['output' => 'unavailable', 'exitCode' => 1];
        }
        @fwrite($socket, "GET / HTTP/1.0\r\nHost: localhost\r\n\r\n");
        $line = @fgets($socket);
        fclose($socket);
        if ($line && strpos($line, 'HTTP/') === 0) {
            return ['output' => 'ready', 'exitCode' => 0];
        }
        return ['output' => 'unavailable', 'exitCode' => 1];
    }

    /**
     * Check that the database accepts TCP connections.
     *
     * @param int    $port Database port inside the container network.
     * @param string $host Database service hostname.
     * @return array{output: string, exitCode: int} Probe result.
     */
    public static function database(int $port, string $host = 'database'): array
    {
        $socket = @fsockopen($host, $port, $errorNumber, $errorMessage, 1);
        if (!$socket) {
            return ['output' => 'unavailable', 'exitCode' => 1];
        }
        fclose($socket);
        return ['output' => 'ready', 'exitCode' => 0];
    }

    /**
     * Check module provisioning state under a shared non-blocking lock.
     *
     * @param string $root Managed application root inside the container.
     * @return array{output: string, exitCode: int} Probe result.
     */
    public static function provisioning(string $root = self::DEFAULT_ROOT): array
    {
        $lockPath = $root . '/.ssdev-provision.lock';
        $lock = null;
        if (is_file($lockPath)) {
            $lock = @fopen($lockPath, 'r');
            if ($lock === false) {
                return ['output' => 'error', 'exitCode' => 3];
            }
            if (!flock($lock, LOCK_SH | LOCK_NB)) {
                fclose($lock);
                return ['output' => 'pending', 'exitCode' => 1];
            }
        }
        $result = 'ready';
        $exitCode = 0;
        try {
            $required = ['.ssdev-initialized', '.ssdev-base-composer.json', 'composer.json', 'vendor/autoload.php'];
            $missing = array_values(array_filter($required, function ($file) use ($root) {
                return !is_file($root . '/' . $file);
            }));
            if ($missing) {
                $result = is_file($root . '/.ssdev-initialized') ? 'incomplete' : 'pending';
                $exitCode = 1;
            }
        } finally {
            if (is_resource($lock)) {
                flock($lock, LOCK_UN);
                fclose($lock);
            }
        }
        return ['output' => $result, 'exitCode' => $exitCode];
    }

    /**
     * Route probe arguments to the matching probe.
     *
     * @param array<int, string> $arguments Probe name and optional value.
     * @return array{output: string, exitCode: int} Probe result.
     * @throws InvalidArgumentException If the probe name is unknown.
     */
    public static function dispatch(array $arguments): array
    {
        $probe = $arguments[0] ?? '';
        $target = $arguments[1] ?? '';
        switch ($probe) {
            case 'http':
                return self::http((int) $target);
            case 'database':
                return self::database((int) $target);
            case 'provisioning':
                return self::provisioning($target === '' ? self::DEFAULT_ROOT : $target);
            default:
                throw new InvalidArgumentException('Unknown readiness probe: ' . $probe);
        }
    }
}
