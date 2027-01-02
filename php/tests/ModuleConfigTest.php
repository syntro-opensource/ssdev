<?php

namespace Ssdev\Tests;

use JsonException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Ssdev\ModuleConfig;
use stdClass;
use Throwable;

/**
 * Verifies the container-side module configuration resolver against shared fixtures.
 */
final class ModuleConfigTest extends TestCase
{
    /**
     * Load the shared JavaScript and PHP configuration fixtures once.
     *
     * @return stdClass Decoded fixture document.
     * @throws JsonException If the fixture file is malformed.
     */
    private static function fixtureData(): stdClass
    {
        static $data = null;
        if ($data === null) {
            $contents = file_get_contents(__DIR__ . '/fixtures/module-config.json');
            if ($contents === false) {
                throw new JsonException('Unable to read the shared module configuration fixtures.');
            }
            $data = json_decode($contents, false, 512, JSON_THROW_ON_ERROR);
        }
        return $data;
    }

    /**
     * Provide shared resolveModuleConfig fixtures.
     *
     * @return array<string, array{0: stdClass}> Fixture rows keyed by name.
     */
    public static function resolveFixtures(): array
    {
        return self::namedFixtures(self::fixtureData()->resolve);
    }

    /**
     * Provide shared cliOverrides fixtures.
     *
     * @return array<string, array{0: stdClass}> Fixture rows keyed by name.
     */
    public static function cliOverrideFixtures(): array
    {
        return self::namedFixtures(self::fixtureData()->cliOverrides);
    }

    /**
     * Provide shared configFromArgs fixtures.
     *
     * @return array<string, array{0: stdClass}> Fixture rows keyed by name.
     */
    public static function configFromArgsFixtures(): array
    {
        return self::namedFixtures(self::fixtureData()->configFromArgs);
    }

    /**
     * Convert a fixture list into data-provider rows keyed by fixture name.
     *
     * @param array<int, stdClass> $fixtures Fixture definitions.
     * @return array<string, array{0: stdClass}> Fixture rows keyed by name.
     */
    private static function namedFixtures(array $fixtures): array
    {
        $rows = [];
        foreach ($fixtures as $fixture) {
            $rows[$fixture->name] = [$fixture];
        }
        return $rows;
    }

    /**
     * Normalize a resolver result to the JSON shape shared with the host implementation.
     *
     * @param mixed $value Result value to normalize.
     * @return mixed JSON-decoded associative value.
     * @throws JsonException If the value cannot be serialized.
     */
    private static function normalized(mixed $value): mixed
    {
        $encoded = json_encode($value, JSON_THROW_ON_ERROR);
        return json_decode($encoded, true, 512, JSON_THROW_ON_ERROR);
    }

    /**
     * Remove a temporary module directory.
     *
     * @param string $directory Temporary directory path.
     * @return void
     */
    private static function removeDirectory(string $directory): void
    {
        $packagePath = $directory . '/package.json';
        if (file_exists($packagePath) || is_link($packagePath)) {
            @unlink($packagePath);
        }
        @rmdir($directory);
    }

    /**
     * Check a thrown error or successful result against a fixture expectation.
     *
     * @param stdClass       $fixture     Fixture definition.
     * @param mixed          $result      Resolver result when no error was thrown.
     * @param Throwable|null $error       Thrown error, if any.
     * @param string         $packagePath Package path used for placeholder replacement.
     * @return void
     */
    private static function assertFixtureOutcome(
        stdClass $fixture,
        mixed $result,
        ?Throwable $error,
        string $packagePath = ''
    ): void {
        $hasError = property_exists($fixture, 'error') || property_exists($fixture, 'errorPrefix');
        if ($hasError) {
            self::assertNotNull($error, 'Expected fixture to throw an error.');
            $message = str_replace('{packagePath}', $packagePath, $error->getMessage());
            if (property_exists($fixture, 'errorPrefix')) {
                $prefix = str_replace('{packagePath}', $packagePath, $fixture->errorPrefix);
                self::assertStringStartsWith($prefix, $message);
            } else {
                $expected = str_replace('{packagePath}', $packagePath, $fixture->error);
                self::assertSame($expected, $message);
            }
            return;
        }
        self::assertNull($error, $error === null ? '' : $error->getMessage());
        self::assertSame(self::normalized($fixture->expected), self::normalized($result));
    }

    /**
     * Verify resolveModuleConfig against the shared fixtures.
     *
     * @param stdClass $fixture Fixture definition.
     * @return void
     */
    #[DataProvider('resolveFixtures')]
    public function testResolveModuleConfig(stdClass $fixture): void
    {
        $directory = sys_get_temp_dir() . '/ssdev-module-config-' . bin2hex(random_bytes(8));
        mkdir($directory);
        $packagePath = $directory . '/package.json';
        $moduleRoot = $directory . ($fixture->moduleRootSuffix ?? '');
        if ($fixture->package->present) {
            if (property_exists($fixture->package, 'json')) {
                $contents = json_encode(
                    $fixture->package->json,
                    JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR
                );
            } else {
                $contents = $fixture->package->raw;
            }
            file_put_contents($packagePath, $contents);
        }
        $options = new stdClass();
        if (property_exists($fixture, 'overrides')) {
            $options->overrides = $fixture->overrides;
        }
        if (property_exists($fixture, 'fallback')) {
            $options->fallback = $fixture->fallback;
        }
        $result = null;
        $error = null;
        try {
            $result = ModuleConfig::resolveModuleConfig($moduleRoot, $options);
        } catch (Throwable $caught) {
            $error = $caught;
        } finally {
            self::removeDirectory($directory);
        }
        self::assertFixtureOutcome($fixture, $result, $error, $packagePath);
    }

    /**
     * Verify cliOverrides against the shared fixtures.
     *
     * @param stdClass $fixture Fixture definition.
     * @return void
     */
    #[DataProvider('cliOverrideFixtures')]
    public function testCliOverrides(stdClass $fixture): void
    {
        $options = property_exists($fixture, 'options') ? $fixture->options : new stdClass();
        $result = null;
        $error = null;
        try {
            $result = ModuleConfig::cliOverrides($fixture->rawArgs, $options);
        } catch (Throwable $caught) {
            $error = $caught;
        }
        self::assertFixtureOutcome($fixture, $result, $error);
    }

    /**
     * Verify configFromArgs against the shared fixtures.
     *
     * @param stdClass $fixture Fixture definition.
     * @return void
     */
    #[DataProvider('configFromArgsFixtures')]
    public function testConfigFromArgs(stdClass $fixture): void
    {
        $result = null;
        $error = null;
        try {
            $result = ModuleConfig::configFromArgs($fixture->args);
        } catch (Throwable $caught) {
            $error = $caught;
        }
        self::assertFixtureOutcome($fixture, $result, $error);
    }
}
