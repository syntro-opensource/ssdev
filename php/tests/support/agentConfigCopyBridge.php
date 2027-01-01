<?php

/**
 * Run the internal agent configuration copy utility for PHPUnit tests.
 *
 * Reads one JSON request from standard input and writes the destination or error as JSON.
 */

require_once __DIR__ . '/../../src/AgentConfigCopy.php';

use Ssdev\AgentConfigCopy;

$input = stream_get_contents(STDIN);
$request = json_decode($input === false ? '' : $input, true, 512, JSON_THROW_ON_ERROR);
try {
    $destination = AgentConfigCopy::copyUserConfig(
        $request['agent'],
        $request['source'],
        $request['home'],
        $request['options'] ?? []
    );
    echo json_encode(['destination' => $destination], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
} catch (Throwable $error) {
    echo json_encode(['error' => $error->getMessage()], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    exit(1);
}
