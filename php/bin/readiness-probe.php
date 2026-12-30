<?php

$result = \Ssdev\ReadinessProbe::dispatch(array_slice($argv ?? [], 1));
echo $result['output'];
exit($result['exitCode']);
