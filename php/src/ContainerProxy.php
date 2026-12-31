<?php

namespace Ssdev;

/**
 * Container-internal ssdev command proxy.
 *
 * Validates the agent environment and either prints container-local information
 * or replaces itself with the requested child process.
 */
final class ContainerProxy
{
    private const COMMAND = 'ssdev';

    private const HELP = <<<'HELP'
ssdev container-internal command proxy

Usage:
  ssdev run -- <command> [args...]
  ssdev exec -- <command> [args...]
  ssdev run host -- <command> [args...]
  ssdev exec host -- <command> [args...]
  ssdev update-module-deps
  ssdev url
  ssdev --help
  ssdev help

run and exec replace this process with the requested executable in the
current agent container, using SSDEV_APP_DIR as the working directory.
The optional host argument is an alias and does not start or
access another container. No Docker, Docker Compose, or Docker socket access
is required. The executed command inherits the current terminal, standard
streams, environment, and native signal handling. PWD is the effective
SSDEV_APP_DIR.

Project and module modes both use SSDEV_APP_DIR for application commands.
SSDEV_PROJECT_DIR is inherited from the agent environment and identifies
the module directory in module mode; the proxy does not change it. Project
mode defaults to the application directory. update-module-deps is available
only in module mode. url prints the internally reachable SSDEV_APP_URL.
HELP;

    /**
     * Run the proxy executable entry point.
     *
     * @param list<string> $arguments Command arguments without the script name.
     * @return int Process exit status.
     */
    public static function main(array $arguments): int
    {
        $environment = getenv();
        if (!is_array($environment)) {
            $environment = [];
        }
        return self::run($arguments, $environment);
    }

    /**
     * Dispatch a proxy command using the supplied arguments and environment.
     *
     * @param list<string>         $arguments   Command arguments without the script name.
     * @param array<string,string> $environment Process environment values.
     * @return int Process exit status.
     */
    public static function run(array $arguments, array $environment): int
    {
        if ($arguments === []) {
            fwrite(STDERR, self::COMMAND . ': missing command' . "\n\n" . self::HELP . "\n");
            return 1;
        }
        $command = array_shift($arguments);
        if (in_array($command, ['--help', '-h', 'help'], true)) {
            if ($arguments !== []) {
                return self::fail('help does not accept arguments');
            }
            if (self::mode($environment) === null) {
                return 1;
            }
            fwrite(STDOUT, self::HELP . "\n");
            return 0;
        }
        if ($command === 'url') {
            return self::printUrl($arguments, $environment);
        }
        if ($command === 'run' || $command === 'exec') {
            return self::execute($command, $arguments, $environment);
        }
        if ($command === 'update-module-deps') {
            return self::updateModuleDeps($arguments, $environment);
        }
        return self::unsupported($command);
    }

    /**
     * Print the internal application URL.
     *
     * @param list<string>         $arguments   Arguments passed to the url command.
     * @param array<string,string> $environment Process environment values.
     * @return int Process exit status.
     */
    private static function printUrl(array $arguments, array $environment): int
    {
        if ($arguments !== []) {
            return self::fail('url does not accept arguments');
        }
        if (self::mode($environment) === null) {
            return 1;
        }
        $url = $environment['SSDEV_APP_URL'] ?? '';
        if ($url === '') {
            return self::fail('SSDEV_APP_URL is not set; cannot determine the application URL');
        }
        $parsed = parse_url(trim($url));
        if ($parsed === false || !isset($parsed['scheme']) || $parsed['scheme'] === '') {
            return self::fail('SSDEV_APP_URL is not a valid URL: ' . $url);
        }
        $scheme = strtolower($parsed['scheme']);
        if (($scheme !== 'http' && $scheme !== 'https') || empty($parsed['host'])) {
            return self::fail('SSDEV_APP_URL must be an HTTP(S) URL: ' . $url);
        }
        fwrite(STDOUT, $url . "\n");
        return 0;
    }

    /**
     * Execute a local run or exec command after changing to the application directory.
     *
     * @param string               $commandName run or exec.
     * @param list<string>         $arguments   Arguments following the command name.
     * @param array<string,string> $environment Process environment values.
     * @return int Process exit status.
     */
    private static function execute(string $commandName, array $arguments, array $environment): int
    {
        if ($arguments === []) {
            return self::fail("missing command; use 'ssdev {$commandName} -- <command>'");
        }
        if ($arguments[0] === 'host') {
            if (($arguments[1] ?? null) !== '--') {
                return self::fail(
                    "expected '--' immediately after the host alias; use 'ssdev {$commandName} host -- <command>'"
                );
            }
            array_shift($arguments);
        } elseif ($arguments[0] !== '--') {
            return self::fail(
                "the service '{$arguments[0]}' is not available inside an ssdev agent container; "
                . "use 'ssdev {$commandName} -- <command>' for local execution"
            );
        }
        array_shift($arguments);
        if ($arguments === []) {
            return self::fail("missing command; use 'ssdev {$commandName} -- <command>'");
        }
        $directory = self::applicationDirectory($environment);
        if ($directory === null) {
            return 1;
        }
        $environment['PWD'] = $directory;
        $command = array_shift($arguments);
        $resolved = self::resolveExecutable($command, $environment);
        if ($resolved['path'] === null) {
            $reason = $resolved['status'] === 126 ? 'permission denied' : 'command not found';
            return self::fail($command . ': ' . $reason, $resolved['status']);
        }
        if (!function_exists('pcntl_exec')) {
            return self::fail('pcntl extension is required');
        }
        // PHP ignores SIGPIPE; restore the default before replacing the process.
        pcntl_signal(SIGPIPE, SIG_DFL);
        if (PHP_ZTS) {
            // PHP ZTS builds keep chdir() virtual; the shell performs the real chdir before exec.
            @pcntl_exec(
                '/bin/sh',
                ['-c', 'cd -- "$1" || exit 1; shift; exec "$@"', self::COMMAND, $directory, $resolved['path'], ...$arguments],
                $environment
            );
        } else {
            @pcntl_exec($resolved['path'], array_values($arguments), $environment);
        }
        $status = pcntl_get_last_error() === PCNTL_ENOENT ? 127 : 126;
        return self::fail($command . ': cannot execute command', $status);
    }

    /**
     * Delegate module dependency updates to the existing updater executable.
     *
     * @param list<string>         $arguments   Arguments passed to update-module-deps.
     * @param array<string,string> $environment Process environment values.
     * @return int Process exit status.
     */
    private static function updateModuleDeps(array $arguments, array $environment): int
    {
        if ($arguments !== []) {
            return self::fail('update-module-deps does not accept arguments');
        }
        $mode = self::mode($environment);
        if ($mode === null) {
            return 1;
        }
        if ($mode !== 'module') {
            return self::fail(
                'update-module-deps is only available in module mode; '
                . 'project mode has no module dependencies to update'
            );
        }
        if (($environment['SSDEV_MODULE_MODE'] ?? '') !== '1') {
            return self::fail('update-module-deps requires SSDEV_MODULE_MODE=1 in a module-mode agent container');
        }
        $updater = dirname(__DIR__) . '/bin/module-dependency-updater.php';
        if (!is_file($updater)) {
            return self::fail('update-module-deps updater is not available');
        }
        if (!function_exists('pcntl_exec')) {
            return self::fail('pcntl extension is required');
        }
        @pcntl_exec($updater, [], $environment);
        return self::fail('update-module-deps updater could not be executed', 126);
    }

    /**
     * Resolve and validate the effective application directory.
     *
     * @param array<string,string> $environment Process environment values.
     * @return string|null Effective physical application directory, or null on failure.
     */
    private static function applicationDirectory(array $environment): ?string
    {
        if (self::mode($environment) === null) {
            return null;
        }
        $appDir = $environment['SSDEV_APP_DIR'] ?? '';
        if ($appDir === '') {
            self::writeError('SSDEV_APP_DIR is not set; cannot determine the application directory');
            return null;
        }
        if (!file_exists($appDir)) {
            self::writeError('SSDEV_APP_DIR does not name an accessible directory: ' . $appDir);
            return null;
        }
        if (!is_dir($appDir)) {
            self::writeError('SSDEV_APP_DIR does not name a directory: ' . $appDir);
            return null;
        }
        if (!@chdir($appDir)) {
            self::writeError('SSDEV_APP_DIR does not name an accessible directory: ' . $appDir);
            return null;
        }
        $effective = getcwd();
        if ($effective === false) {
            self::writeError('SSDEV_APP_DIR does not name an accessible directory: ' . $appDir);
            return null;
        }
        return $effective;
    }

    /**
     * Locate an executable command either directly or through PATH.
     *
     * @param string               $command     Command name or path.
     * @param array<string,string> $environment Process environment values.
     * @return array{path: string|null, status: int} Resolved path and failure status when unresolved.
     */
    private static function resolveExecutable(string $command, array $environment): array
    {
        if ($command === '') {
            return ['path' => null, 'status' => 127];
        }
        if (str_contains($command, '/')) {
            if (!file_exists($command)) {
                return ['path' => null, 'status' => 127];
            }
            if (is_dir($command) || !is_executable($command)) {
                return ['path' => null, 'status' => 126];
            }
            return ['path' => $command, 'status' => 0];
        }
        $permissionDenied = false;
        $searchPath = $environment['PATH'] ?? '';
        foreach (explode(PATH_SEPARATOR, $searchPath) as $directory) {
            $candidate = ($directory === '' ? '.' : $directory) . '/' . $command;
            if (!file_exists($candidate)) {
                continue;
            }
            if (is_dir($candidate) || !is_executable($candidate)) {
                $permissionDenied = true;
                continue;
            }
            return ['path' => $candidate, 'status' => 0];
        }
        return ['path' => null, 'status' => $permissionDenied ? 126 : 127];
    }

    /**
     * Report an unsupported host-side command.
     *
     * @param string $command Command name.
     * @return int Process exit status.
     */
    private static function unsupported(string $command): int
    {
        if (in_array($command, ['up', 'serve', 'down', 'build', 'pull'], true)) {
            return self::fail(
                "The command 'ssdev {$command}' is not available inside an ssdev agent container.\n\n"
                . 'Container lifecycle management must be performed from the host machine.'
            );
        }
        return self::fail(
            "The command 'ssdev {$command}' is not available inside an ssdev agent container.\n\n"
            . 'Supported commands are run, exec, update-module-deps, url, --help, and help.'
        );
    }

    /**
     * Validate the agent mode from the environment.
     *
     * @param array<string,string> $environment Process environment values.
     * @return string|null Valid mode, or null when the mode is invalid.
     */
    private static function mode(array $environment): ?string
    {
        $mode = $environment['SSDEV_MODE'] ?? '';
        if ($mode !== 'project' && $mode !== 'module') {
            self::writeError("SSDEV_MODE must be either 'project' or 'module' in an ssdev agent container");
            return null;
        }
        return $mode;
    }

    /**
     * Write a proxy error message to STDERR.
     *
     * @param string $message Error message.
     * @return void
     */
    private static function writeError(string $message): void
    {
        fwrite(STDERR, self::COMMAND . ': ' . $message . "\n");
    }

    /**
     * Report a proxy failure and return an exit status.
     *
     * @param string $message Error message.
     * @param int    $status  Failure exit status.
     * @return int Failure exit status.
     */
    private static function fail(string $message, int $status = 1): int
    {
        self::writeError($message);
        return $status;
    }
}
