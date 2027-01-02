<?php

namespace Ssdev;

use InvalidArgumentException;
use JsonException;
use RuntimeException;
use TypeError;
use stdClass;

/**
 * Resolve module configuration with the same rules as the host CLI.
 *
 * The host JavaScript implementation in commands/moduleConfig.js remains the
 * reference for the host CLI. Shared fixtures keep both implementations aligned.
 */
final class ModuleConfig
{
    public const DEFAULT_MODULE_RECIPE = 'silverstripe/installer:^6';

    /**
     * Validate module dependencies as an object of package names to constraints.
     *
     * @param mixed $moduleDeps Module dependency value or JSON string.
     * @return stdClass Validated package constraints.
     * @throws InvalidArgumentException If the value is not a valid dependency object.
     */
    public static function validateModuleDeps(mixed $moduleDeps): stdClass
    {
        if ($moduleDeps === null) {
            return new stdClass();
        }
        if (is_string($moduleDeps)) {
            $decoded = json_decode($moduleDeps, false);
            if (json_last_error() === JSON_ERROR_NONE) {
                if ($decoded === null) {
                    throw new TypeError('Cannot convert undefined or null to object');
                }
                $moduleDeps = $decoded;
            }
        }
        if (is_object($moduleDeps)) {
            $entries = get_object_vars($moduleDeps);
        } elseif (is_array($moduleDeps) && !array_is_list($moduleDeps)) {
            $entries = $moduleDeps;
        } else {
            throw new InvalidArgumentException(
                'ssdev.module-deps must be an object of package names to version constraints.'
            );
        }
        $validated = [];
        foreach ($entries as $name => $constraint) {
            $name = (string) $name;
            if (self::trimJsWhitespace($name) === '' || !is_string($constraint)
                || self::trimJsWhitespace($constraint) === '') {
                throw new InvalidArgumentException(
                    'Each ssdev.module-deps entry must have a package name and non-empty string constraint.'
                );
            }
            $validated[$name] = $constraint;
        }
        return (object) $validated;
    }

    /**
     * Validate an optional module development-app path.
     *
     * @param mixed $moduleApp Module app path value.
     * @return string Validated module app path.
     * @throws InvalidArgumentException If the path is empty or not a string.
     */
    public static function validateModuleApp(mixed $moduleApp): string
    {
        if (!is_string($moduleApp) || self::trimJsWhitespace($moduleApp) === '') {
            throw new InvalidArgumentException(
                'ssdev.module-app must be a non-empty relative path within the module repository.'
            );
        }
        return $moduleApp;
    }

    /**
     * Read the ssdev configuration from the module package.json.
     *
     * @param string $moduleRoot Module repository root.
     * @return array{exists: bool, ssdev: stdClass} Package existence and ssdev configuration.
     * @throws InvalidArgumentException If package.json or its ssdev field has an invalid shape.
     * @throws RuntimeException If package.json cannot be read or parsed.
     */
    public static function readPackage(string $moduleRoot): array
    {
        $packagePath = self::packagePath($moduleRoot);
        if (!file_exists($packagePath)) {
            return ['exists' => false, 'ssdev' => new stdClass()];
        }
        $contents = @file_get_contents($packagePath);
        if ($contents === false) {
            throw new RuntimeException('Could not read ' . $packagePath . '.');
        }
        try {
            $packageJson = json_decode($contents, false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $error) {
            throw new RuntimeException('Could not parse ' . $packagePath . ': ' . $error->getMessage(), 0, $error);
        }
        if (!is_object($packageJson)) {
            throw new InvalidArgumentException($packagePath . ' must contain a JSON object.');
        }
        if (!property_exists($packageJson, 'ssdev')) {
            return ['exists' => true, 'ssdev' => new stdClass()];
        }
        $ssdev = $packageJson->ssdev;
        if (!is_object($ssdev)) {
            throw new InvalidArgumentException('ssdev configuration in package.json must be an object.');
        }
        return ['exists' => true, 'ssdev' => $ssdev];
    }

    /**
     * Build module configuration from parsed CLI or package arguments.
     *
     * @param mixed $args Argument container with recipe, module-deps and module-app keys.
     * @return array<string, mixed> Module configuration.
     * @throws InvalidArgumentException If module dependencies or module app are invalid.
     */
    public static function configFromArgs(mixed $args): array
    {
        $recipe = self::ownValue($args, 'recipe');
        if (!self::isTruthy($recipe)) {
            $recipe = self::DEFAULT_MODULE_RECIPE;
        }
        $moduleDeps = self::validateModuleDeps(
            self::hasOwn($args, 'module-deps') ? self::ownValue($args, 'module-deps') : null
        );
        $config = [
            'recipe' => $recipe,
            'moduleDeps' => $moduleDeps,
        ];
        if (self::hasOwn($args, 'module-app')) {
            $config['moduleApp'] = self::validateModuleApp(self::ownValue($args, 'module-app'));
        }
        return $config;
    }

    /**
     * Extract explicit module CLI overrides from raw arguments before the command.
     *
     * @param array<int, string> $rawArgs Raw process arguments.
     * @param mixed              $options Optional command name or explicit command index.
     * @return array<string, mixed> Explicit overrides using resolver keys.
     * @throws InvalidArgumentException If a CLI module dependency override is invalid.
     */
    public static function cliOverrides(array $rawArgs, mixed $options = []): array
    {
        $names = [
            'recipe' => 'recipe',
            'module-deps' => 'moduleDeps',
            'module-app' => 'moduleApp',
        ];
        $doubleDash = array_search('--', $rawArgs, true);
        $optionArgs = $doubleDash === false ? $rawArgs : array_slice($rawArgs, 0, $doubleDash);
        if (self::hasOwn($options, 'commandIndex')) {
            $commandIndex = self::ownValue($options, 'commandIndex');
        } else {
            $command = self::ownValue($options, 'command');
            if (self::isTruthy($command)) {
                $found = array_search($command, $rawArgs, true);
                $commandIndex = $found === false ? -1 : (int) $found;
            } else {
                $commandIndex = -1;
            }
        }
        $globalArgs = $commandIndex === -1 || $commandIndex === -1.0
            ? $optionArgs
            : array_slice($optionArgs, 0, (int) $commandIndex);
        $overrides = [];
        foreach ($names as $option => $key) {
            $value = self::rawOptionValue($globalArgs, $option);
            if ($value === null) {
                continue;
            }
            $overrides[$key] = $key === 'moduleDeps' ? self::validateModuleDeps($value) : $value;
        }
        $dotted = self::dottedModuleDeps($globalArgs);
        if (count(get_object_vars($dotted)) > 0) {
            $overrides['moduleDepsDotted'] = self::validateModuleDeps($dotted);
        }
        return $overrides;
    }

    /**
     * Resolve the effective module configuration.
     *
     * @param string $moduleRoot Module repository root.
     * @param mixed  $options    Optional overrides and fallback configuration.
     * @return array<string, mixed> Resolved recipe, moduleDeps, optional moduleApp and preserveModuleApp.
     * @throws InvalidArgumentException If configuration values are invalid.
     * @throws RuntimeException If package.json cannot be read or parsed.
     */
    public static function resolveModuleConfig(string $moduleRoot, mixed $options = []): array
    {
        $overrides = self::ownValue($options, 'overrides');
        $fallback = self::hasOwn($options, 'fallback') ? self::ownValue($options, 'fallback') : [];
        $packageConfig = self::readPackage($moduleRoot);
        $fileConfig = $packageConfig['ssdev'];
        $explicit = self::toArray($overrides);
        if (self::hasOwn($explicit, 'module-deps') && !self::hasOwn($explicit, 'moduleDeps')) {
            $explicit['moduleDeps'] = $explicit['module-deps'];
        }
        if (self::hasOwn($explicit, 'module-app') && !self::hasOwn($explicit, 'moduleApp')) {
            $explicit['moduleApp'] = $explicit['module-app'];
        }
        $packageExists = $packageConfig['exists'];
        $found = false;

        $recipe = self::resolveValue(
            $explicit,
            $fileConfig,
            $packageExists,
            $fallback,
            'recipe',
            'recipe',
            $found
        );
        if (!self::isTruthy($recipe)) {
            $recipe = self::DEFAULT_MODULE_RECIPE;
        }
        if (!is_string($recipe) || self::trimJsWhitespace($recipe) === '') {
            throw new InvalidArgumentException('ssdev.recipe must be a non-empty string.');
        }

        if (self::hasOwn($explicit, 'moduleDeps')) {
            $moduleDeps = self::validateModuleDeps(self::ownValue($explicit, 'moduleDeps'));
        } else {
            $rawDeps = self::resolveValue(
                $explicit,
                $fileConfig,
                $packageExists,
                $fallback,
                'moduleDeps',
                'module-deps',
                $found
            );
            $moduleDeps = self::validateModuleDeps($found ? $rawDeps : null);
        }
        if (self::hasOwn($explicit, 'moduleDepsDotted')) {
            $dotted = self::validateModuleDeps(self::ownValue($explicit, 'moduleDepsDotted'));
            $moduleDeps = (object) array_replace(
                get_object_vars($moduleDeps),
                get_object_vars($dotted)
            );
        }

        $rawApp = self::resolveValue(
            $explicit,
            $fileConfig,
            $packageExists,
            $fallback,
            'moduleApp',
            'module-app',
            $found
        );
        $moduleApp = $found ? self::validateModuleApp($rawApp) : null;
        $preserveModuleApp = !$packageExists
            && !self::hasOwn($explicit, 'moduleApp')
            && $moduleApp === null;

        $config = [
            'recipe' => $recipe,
            'moduleDeps' => $moduleDeps,
        ];
        if ($moduleApp !== null) {
            $config['moduleApp'] = $moduleApp;
        }
        $config['preserveModuleApp'] = $preserveModuleApp;
        return $config;
    }

    /**
     * Build the package.json path for a module root.
     *
     * @param string $moduleRoot Module repository root.
     * @return string Path to package.json.
     */
    private static function packagePath(string $moduleRoot): string
    {
        $joined = $moduleRoot === '' ? 'package.json' : $moduleRoot . '/package.json';
        $absolute = str_starts_with($joined, '/');
        $segments = [];
        foreach (explode('/', $joined) as $segment) {
            if ($segment === '' || $segment === '.') {
                continue;
            }
            if ($segment === '..') {
                $last = end($segments);
                if ($last !== false && $last !== '..') {
                    array_pop($segments);
                } elseif (!$absolute) {
                    $segments[] = '..';
                }
                continue;
            }
            $segments[] = $segment;
        }
        $normalized = implode('/', $segments);
        return $absolute ? '/' . $normalized : $normalized;
    }

    /**
     * Convert an object or array container into a top-level array.
     *
     * @param mixed $value Container value.
     * @return array<string, mixed> Top-level values.
     */
    private static function toArray(mixed $value): array
    {
        if (is_array($value)) {
            return $value;
        }
        if (is_object($value)) {
            return get_object_vars($value);
        }
        return [];
    }

    /**
     * Check whether a container has an own key.
     *
     * @param mixed  $container Container value.
     * @param string $key       Key to check.
     * @return bool True when the key exists.
     */
    private static function hasOwn(mixed $container, string $key): bool
    {
        if (is_array($container)) {
            return array_key_exists($key, $container);
        }
        if (is_object($container)) {
            return array_key_exists($key, get_object_vars($container));
        }
        return false;
    }

    /**
     * Read an own key from a container.
     *
     * @param mixed  $container Container value.
     * @param string $key       Key to read.
     * @return mixed Stored value or null when absent.
     */
    private static function ownValue(mixed $container, string $key): mixed
    {
        if (is_array($container)) {
            return $container[$key] ?? null;
        }
        if (is_object($container)) {
            $values = get_object_vars($container);
            return $values[$key] ?? null;
        }
        return null;
    }

    /**
     * Apply JavaScript truthiness to a decoded JSON value.
     *
     * @param mixed $value Value to inspect.
     * @return bool True when JavaScript would consider the value truthy.
     */
    private static function isTruthy(mixed $value): bool
    {
        if ($value === null || $value === false) {
            return false;
        }
        if (is_string($value)) {
            return $value !== '';
        }
        if (is_int($value) || is_float($value)) {
            return $value != 0;
        }
        return true;
    }

    /**
     * Resolve one configuration value using explicit, package and fallback precedence.
     *
     * @param array<string, mixed> $explicit      Normalized explicit overrides.
     * @param mixed                $fileConfig    Package ssdev configuration.
     * @param bool                 $packageExists Whether package.json exists.
     * @param mixed                $fallback      Fallback configuration.
     * @param string               $key           Resolver key.
     * @param string               $fileKey       Package configuration key.
     * @param bool                 $found         Receives whether a value was found.
     * @return mixed Resolved value or null when absent.
     */
    private static function resolveValue(
        array $explicit,
        mixed $fileConfig,
        bool $packageExists,
        mixed $fallback,
        string $key,
        string $fileKey,
        bool &$found
    ): mixed {
        if (self::hasOwn($explicit, $key)) {
            $found = true;
            return self::ownValue($explicit, $key);
        }
        if ($packageExists && self::hasOwn($fileConfig, $fileKey)) {
            $found = true;
            return self::ownValue($fileConfig, $fileKey);
        }
        if (!$packageExists && $fallback === null) {
            throw new TypeError('Cannot convert undefined or null to object');
        }
        if (!$packageExists && self::hasOwn($fallback, $key)) {
            $found = true;
            return self::ownValue($fallback, $key);
        }
        $found = false;
        return null;
    }

    /**
     * Read the last matching option value from argument tokens.
     *
     * @param array<int, string> $optionArgs Argument tokens before the command.
     * @param string             $option     Option name without leading dashes.
     * @return string|null Option value or null when absent.
     */
    private static function rawOptionValue(array $optionArgs, string $option): ?string
    {
        $prefix = '--' . $option;
        $found = false;
        $value = null;
        $count = count($optionArgs);
        foreach ($optionArgs as $index => $argument) {
            if (!is_string($argument)) {
                continue;
            }
            if ($argument === $prefix && $index + 1 < $count
                && !str_starts_with((string) $optionArgs[$index + 1], '--')) {
                $value = (string) $optionArgs[$index + 1];
                $found = true;
            } elseif (str_starts_with($argument, $prefix . '=')) {
                $value = substr($argument, strlen($prefix) + 1);
                $found = true;
            }
        }
        return $found ? $value : null;
    }

    /**
     * Collect dotted module dependency overrides from argument tokens.
     *
     * @param array<int, string> $optionArgs Argument tokens before the command.
     * @return stdClass Dependency overrides keyed by package name.
     */
    private static function dottedModuleDeps(array $optionArgs): stdClass
    {
        $prefix = '--module-deps.';
        $overrides = new stdClass();
        foreach ($optionArgs as $index => $argument) {
            if (!is_string($argument) || !str_starts_with($argument, $prefix)) {
                continue;
            }
            $assignment = substr($argument, strlen($prefix));
            $separator = strpos($assignment, '=');
            if ($separator === false) {
                $name = $assignment;
                $value = $optionArgs[$index + 1] ?? null;
            } else {
                $name = substr($assignment, 0, $separator);
                $value = substr($assignment, $separator + 1);
            }
            if ($name !== '' && $value !== null && !str_starts_with((string) $value, '--')) {
                $overrides->{$name} = (string) $value;
            }
        }
        return $overrides;
    }

    /**
     * Trim JavaScript whitespace characters for validation parity.
     *
     * @param string $value Value to trim.
     * @return string Value without leading or trailing JavaScript whitespace.
     */
    private static function trimJsWhitespace(string $value): string
    {
        $trimmed = preg_replace(
            '/^[\p{Z}\x{0009}-\x{000D}\x{FEFF}]+|[\p{Z}\x{0009}-\x{000D}\x{FEFF}]+$/u',
            '',
            $value
        );
        return $trimmed ?? $value;
    }
}
