<?php

/**
 * Run the agent entrypoint with explicit environment and internal test options.
 *
 * Reads one JSON request from standard input and exits with the entrypoint status.
 */

require_once __DIR__ . '/../../src/AgentConfigCopy.php';
require_once __DIR__ . '/../../src/AgentEntrypoint.php';

use Ssdev\AgentEntrypoint;

$input = stream_get_contents(STDIN);
$request = json_decode($input === false ? '' : $input, true, 512, JSON_THROW_ON_ERROR);
$options = $request['options'] ?? [];
if (!empty($options['failUnlink'])) {
    unset($options['failUnlink']);
    $options['unlink'] = static fn (string $path): bool => false;
}
exit(AgentEntrypoint::run(
    $request['arguments'] ?? [],
    $request['environment'] ?? [],
    $options
));
