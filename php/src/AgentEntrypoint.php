<?php

namespace Ssdev;

use RuntimeException;
use Throwable;

/**
 * Container agent entrypoint.
 *
 * Detects the coding agent, copies staged user configuration into the native
 * home, installs mode-specific instructions, and replaces itself with the
 * requested agent command.
 */
final class AgentEntrypoint
{
    private const AGENTS = ['pi', 'copilot', 'opencode'];
    private const DEFAULT_USER_CONFIG_DIR = '/opt/ssdev/user-config';
    private const DEFAULT_INSTRUCTIONS_ROOT = '/opt/ssdev/agent-instructions';

    /**
     * Run the agent entrypoint executable.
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
     * Execute the entrypoint logic using supplied arguments and environment.
     *
     * @param list<string>         $arguments   Command arguments without the script name.
     * @param array<string,string> $environment Process environment values.
     * @param array<string, mixed> $options     Internal instruction root, fallback home, mountpoint, and unlink overrides.
     * @return int Process exit status.
     */
    public static function run(array $arguments, array $environment, array $options = []): int
    {
        $agent = $environment['SSDEV_AGENT_NAME'] ?? '';
        if ($agent === '' && $arguments !== []) {
            $basename = basename($arguments[0]);
            if (in_array($basename, self::AGENTS, true)) {
                $agent = $basename;
            }
        }
        if ($agent === '') {
            if ($arguments === []) {
                self::writeError('missing agent command');
                return 1;
            }
            return self::execCommand($arguments, $environment);
        }
        if ($arguments === []) {
            self::writeError('missing command for ' . $agent);
            return 1;
        }
        if (!in_array($agent, self::AGENTS, true)) {
            self::writeError('unsupported agent name: ' . $agent);
            return 1;
        }

        $sourceDir = $environment['SSDEV_USER_CONFIG_DIR'] ?? '';
        if ($sourceDir === '') {
            $sourceDir = self::DEFAULT_USER_CONFIG_DIR;
        }
        $stagingState = self::stagingState($sourceDir);
        if ($stagingState === null) {
            return 1;
        }
        if ($stagingState === 'present' && (is_link($sourceDir) || !is_dir($sourceDir))) {
            self::writeError('user configuration staging path is not a real directory: ' . $sourceDir);
            return 1;
        }
        $mode = $environment['SSDEV_MODE'] ?? '';
        if ($stagingState === 'missing' && $mode !== 'project' && $mode !== 'module') {
            return self::execCommand($arguments, $environment);
        }

        $homeFallback = false;
        $home = $environment['HOME'] ?? '';
        if ($home === '' || $home[0] !== '/' || !is_dir($home) || !is_writable($home)) {
            $uid = self::effectiveUid();
            if ($uid === 1000 && is_dir('/home/agent') && is_writable('/home/agent')) {
                $home = '/home/agent';
            } else {
                $home = $options['fallbackHome'] ?? '/tmp';
            }
            $homeFallback = true;
        }
        if (!is_dir($home) || !is_writable($home)) {
            self::writeError('no writable home directory for ' . $agent);
            return 1;
        }

        $emptySource = null;
        try {
            if ($stagingState === 'missing') {
                try {
                    $emptySource = self::createTempDirectory();
                } catch (Throwable $error) {
                    self::writeError($error->getMessage());
                    return 1;
                }
                $sourceDir = $emptySource;
            }
            $cwd = getcwd() ?: '/';
            $copyOptions = [
                'env' => $environment,
                'cwd' => $cwd,
            ];
            if (isset($options['mountpoint'])) {
                $copyOptions['mountpoint'] = $options['mountpoint'];
            }
            if (isset($options['unlink'])) {
                $copyOptions['unlink'] = $options['unlink'];
            }
            try {
                $nativeDir = AgentConfigCopy::copyUserConfig($agent, $sourceDir, $home, $copyOptions);
            } catch (Throwable $error) {
                self::writeError($error->getMessage());
                return 1;
            }
            if ($emptySource !== null) {
                @rmdir($emptySource);
                $emptySource = null;
            }
            if ($mode === 'project' || $mode === 'module') {
                $instructionsRoot = $options['instructionsRoot'] ?? self::DEFAULT_INSTRUCTIONS_ROOT;
                try {
                    if (!self::prepareContext($agent, $mode, $nativeDir, $instructionsRoot)) {
                        self::writeError('could not prepare native instructions');
                        return 1;
                    }
                } catch (Throwable $error) {
                    self::writeError('could not prepare native instructions');
                    return 1;
                }
            }
        } finally {
            if ($emptySource !== null) {
                @rmdir($emptySource);
            }
        }

        if ($homeFallback) {
            $environment['HOME'] = $home;
        }
        return self::execCommand($arguments, $environment);
    }

    /**
     * Return the effective user id when POSIX functions are unavailable.
     *
     * @return int|null Effective uid, or null when it cannot be determined.
     */
    private static function effectiveUid(): ?int
    {
        if (function_exists('posix_geteuid')) {
            return posix_geteuid();
        }
        $pipes = [];
        $process = @proc_open(
            ['id', '-u'],
            [1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes
        );
        if (!is_resource($process)) {
            return null;
        }
        $output = trim((string) stream_get_contents($pipes[1]));
        fclose($pipes[1]);
        return proc_close($process) === 0 && ctype_digit($output) ? (int) $output : null;
    }

    /**
     * Determine whether the staging path is present or missing.
     *
     * @param string $sourceDir Staging path.
     * @return string|null 'present', 'missing', or null after reporting an error.
     */
    private static function stagingState(string $sourceDir): ?string
    {
        if (@lstat($sourceDir) !== false) {
            return 'present';
        }
        $code = AgentConfigCopy::statErrorCode($sourceDir);
        if ($code === 'ENOENT') {
            return 'missing';
        }
        self::writeError('cannot access ' . $sourceDir . ': ' . $code);
        return null;
    }

    /**
     * Create an empty temporary configuration source directory.
     *
     * @return string Temporary directory path.
     */
    private static function createTempDirectory(): string
    {
        $directory = sys_get_temp_dir() . '/ssdev-config-' . bin2hex(random_bytes(8));
        if (!@mkdir($directory, 0700)) {
            throw new RuntimeException('could not create empty configuration directory');
        }
        @chmod($directory, 0700);
        return $directory;
    }

    /**
     * Install static project or module instructions into the native instruction file.
     *
     * @param string $agent            Coding agent name.
     * @param string $mode             Validated mode, project or module.
     * @param string $nativeDir        Fresh native configuration directory.
     * @param string $instructionsRoot Static instructions root.
     * @return bool Whether preparation succeeded.
     */
    private static function prepareContext(
        string $agent,
        string $mode,
        string $nativeDir,
        string $instructionsRoot
    ): bool {
        $contextFile = rtrim($instructionsRoot, '/') . '/' . $agent . '/' . $mode . '.md';
        $nativeFile = match ($agent) {
            'pi' => $nativeDir . '/AGENTS.md',
            'copilot' => $nativeDir . '/copilot-instructions.md',
            'opencode' => $nativeDir . '/AGENTS.md',
            default => throw new RuntimeException('unsupported agent name: ' . $agent),
        };
        if (is_link($nativeDir) || !is_dir($nativeDir)) {
            self::writeError('native instruction directory is not a real directory: ' . $nativeDir);
            return false;
        }
        if (is_link($contextFile) || !is_file($contextFile) || !is_readable($contextFile)) {
            self::writeError('cannot read ' . $agent . ' ' . $mode . ' instructions: ' . $contextFile);
            return false;
        }
        if (is_link($nativeFile)) {
            self::writeError('refusing to write through symlink: ' . $nativeFile);
            return false;
        }
        $exists = file_exists($nativeFile);
        if ($exists && !is_file($nativeFile)) {
            self::writeError('native instruction path is not a regular file: ' . $nativeFile);
            return false;
        }
        if ($exists && !is_readable($nativeFile)) {
            self::writeError('cannot read native instructions: ' . $nativeFile);
            return false;
        }
        $context = @file_get_contents($contextFile);
        if ($context === false) {
            throw new RuntimeException('could not read context file');
        }
        $content = $context;
        if ($exists) {
            $native = @file_get_contents($nativeFile);
            if ($native === false) {
                throw new RuntimeException('could not read native instructions');
            }
            $content .= "\n\n" . $native;
        }
        $temp = self::createTempFile($nativeDir);
        try {
            $written = @file_put_contents($temp, $content);
            if ($written === false || $written !== strlen($content)) {
                throw new RuntimeException('could not write context file');
            }
            if (!@rename($temp, $nativeFile)) {
                throw new RuntimeException('could not install context file');
            }
            $temp = null;
        } finally {
            if ($temp !== null && file_exists($temp)) {
                @unlink($temp);
            }
        }
        return true;
    }

    /**
     * Create a private temporary file beside the native instruction file.
     *
     * @param string $directory Directory for the temporary file.
     * @return string Temporary file path.
     */
    private static function createTempFile(string $directory): string
    {
        for ($attempt = 0; $attempt < 100; $attempt++) {
            $path = rtrim($directory, '/') . '/.ssdev-context.' . bin2hex(random_bytes(6));
            $handle = @fopen($path, 'x');
            if ($handle !== false) {
                fclose($handle);
                @chmod($path, 0600);
                return $path;
            }
        }
        throw new RuntimeException('could not create temporary context file');
    }

    /**
     * Replace this process with the requested target command.
     *
     * @param list<string>         $arguments   Command and arguments.
     * @param array<string,string> $environment Process environment values.
     * @return int Process exit status when replacement fails.
     */
    private static function execCommand(array $arguments, array $environment): int
    {
        if (!function_exists('pcntl_exec')) {
            self::writeError('pcntl extension is required');
            return 1;
        }
        $command = array_shift($arguments);
        if ($command === null) {
            self::writeError('missing agent command');
            return 1;
        }
        $resolved = self::resolveExecutable($command, $environment);
        if ($resolved['path'] === null) {
            $reason = $resolved['status'] === 126 ? 'permission denied' : 'command not found';
            self::writeError($command . ': ' . $reason);
            return $resolved['status'];
        }
        // PHP ignores SIGPIPE; restore the default before replacing the process.
        pcntl_signal(SIGPIPE, SIG_DFL);
        @pcntl_exec($resolved['path'], array_values($arguments), $environment);
        $status = pcntl_get_last_error() === PCNTL_ENOENT ? 127 : 126;
        self::writeError($command . ': cannot execute command');
        return $status;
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
        $searchPath = $environment['PATH'] ?? '/usr/local/bin:/usr/bin:/bin';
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
     * Write an entrypoint error message to STDERR.
     *
     * @param string $message Error message.
     * @return void
     */
    private static function writeError(string $message): void
    {
        fwrite(STDERR, 'ssdev: ' . $message . "\n");
    }
}
