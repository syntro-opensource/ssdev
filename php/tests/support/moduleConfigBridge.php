<?php

/**
 * Run the PHP module configuration resolver for cross-language parity tests.
 *
 * Reads one JSON request from standard input and writes the result or error as JSON.
 */

require_once __DIR__ . '/../../src/ModuleConfig.php';

use Ssdev\ModuleConfig;

$input = stream_get_contents(STDIN);
$request = json_decode($input === false ? '' : $input, false, 512, JSON_THROW_ON_ERROR);
$response = [];
try {
    if ($request->operation === 'resolveModuleConfig') {
        $options = $request->options ?? new stdClass();
        $response['result'] = ModuleConfig::resolveModuleConfig($request->moduleRoot, $options);
    } elseif ($request->operation === 'cliOverrides') {
        $options = $request->options ?? new stdClass();
        $response['result'] = (object) ModuleConfig::cliOverrides($request->rawArgs, $options);
    } elseif ($request->operation === 'configFromArgs') {
        $response['result'] = ModuleConfig::configFromArgs($request->args);
    } else {
        throw new InvalidArgumentException('Unknown operation.');
    }
} catch (Throwable $error) {
    $response['error'] = $error->getMessage();
}
echo json_encode($response, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
