<?php

namespace Ssdev;

use JsonException;
use RuntimeException;
use Throwable;

/**
 * Update the mounted Silverstripe instance from the module package configuration.
 *
 * The updater resolves the module configuration, builds the update payload,
 * applies the agent Composer home, and invokes module provisioning in-process.
 */
final class ModuleDependencyUpdater
{
    private const COMMAND = 'ssdev-update-module-deps';

    /**
     * Run the updater executable entry point.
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
     * Update the mounted instance using the supplied arguments and environment.
     *
     * @param list<string>         $arguments   Command arguments without the script name.
     * @param array<string,string> $environment Process environment values.
     * @param callable|null        $provision   Optional provisioning callback for tests.
     * @return int Process exit status.
     */
    public static function run(array $arguments, array $environment, ?callable $provision = null): int
    {
        if (($environment['SSDEV_MODULE_MODE'] ?? null) !== '1') {
            return self::fail('available only for agents started by ssdev in module mode');
        }
        if ($arguments !== []) {
            return self::fail('does not accept arguments');
        }
        try {
            $payload = self::buildPayload($environment, self::resolveConfig($environment));
            $previousHome = getenv('COMPOSER_HOME');
            putenv('COMPOSER_HOME=' . self::composerHome($environment));
            try {
                ModuleProvisioning::provision($payload);
            } finally {
                if ($previousHome === false) {
                    putenv('COMPOSER_HOME');
                } else {
                    putenv('COMPOSER_HOME=' . $previousHome);
                }
            }
        } catch (Throwable $error) {
            return self::fail($error->getMessage());
        }
        return 0;
    }

    /**
     * Resolve the current module configuration from package.json and environment overrides.
     *
     * @param array<string,string> $environment Process environment values.
     * @return array<string, mixed> Resolved module configuration.
     * @throws RuntimeException If environment configuration is invalid JSON.
     */
    public static function resolveConfig(array $environment): array
    {
        $fallback = self::environmentJson($environment, 'SSDEV_MODULE_CONFIG');
        $overrides = self::environmentJson($environment, 'SSDEV_MODULE_CLI_OVERRIDES');
        return ModuleConfig::resolveModuleConfig(
            self::moduleRoot($environment),
            ['fallback' => $fallback, 'overrides' => $overrides]
        );
    }

    /**
     * Build the provisioning update payload from resolved module configuration.
     *
     * @param array<string,string> $environment Process environment values.
     * @param array<string, mixed> $config      Resolved module configuration.
     * @return array<string, mixed> Provisioning payload.
     */
    public static function buildPayload(array $environment, array $config): array
    {
        $moduleRoot = self::moduleRoot($environment);
        $payload = [
            'action' => 'update',
            'root' => self::instanceRoot($environment),
            'moduleManifest' => rtrim($moduleRoot, '/') . '/composer.json',
            'recipe' => $config['recipe'],
            'moduleDeps' => $config['moduleDeps'],
        ];
        if (array_key_exists('moduleApp', $config) && $config['moduleApp'] !== null) {
            $payload['moduleApp'] = $config['moduleApp'];
        }
        $payload['requireInitialized'] = true;
        $payload['agent'] = true;
        if (!empty($config['preserveModuleApp'])) {
            $payload['preserveModuleApp'] = true;
        }
        return $payload;
    }

    /**
     * Determine the Composer home directory for the agent.
     *
     * @param array<string,string> $environment Process environment values.
     * @return string Composer home path.
     */
    private static function composerHome(array $environment): string
    {
        $home = $environment['HOME'] ?? '';
        if (!is_string($home) || $home === '') {
            $home = '/tmp';
        }
        return rtrim($home, '/') . '/.composer';
    }

    /**
     * Resolve the module checkout root from the environment.
     *
     * @param array<string,string> $environment Process environment values.
     * @return string Module root path.
     */
    private static function moduleRoot(array $environment): string
    {
        $value = $environment['SSDEV_MODULE_ROOT'] ?? '';
        return is_string($value) && $value !== '' ? $value : '/workspace/module';
    }

    /**
     * Resolve the managed instance root from the environment.
     *
     * @param array<string,string> $environment Process environment values.
     * @return string Instance root path.
     */
    private static function instanceRoot(array $environment): string
    {
        $value = $environment['SSDEV_INSTANCE_ROOT'] ?? '';
        return is_string($value) && $value !== '' ? $value : '/var/www/html';
    }

    /**
     * Decode a JSON environment variable, treating an absent value as an empty object.
     *
     * @param array<string,string> $environment Process environment values.
     * @param string               $name        Environment variable name.
     * @return mixed Decoded JSON value.
     * @throws RuntimeException If the value is not valid JSON.
     */
    private static function environmentJson(array $environment, string $name): mixed
    {
        $raw = $environment[$name] ?? '';
        if (!is_string($raw) || $raw === '') {
            return new \stdClass();
        }
        try {
            return json_decode($raw, false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $error) {
            throw new RuntimeException($name . ' must contain JSON: ' . $error->getMessage(), 0, $error);
        }
    }

    /**
     * Report an updater failure and return a non-zero exit status.
     *
     * @param string $message Error message.
     * @return int Failure exit status.
     */
    private static function fail(string $message): int
    {
        fwrite(STDERR, self::COMMAND . ': ' . $message . "\n");
        return 1;
    }
}
