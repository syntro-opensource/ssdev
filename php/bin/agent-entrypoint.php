#!/usr/bin/env php
<?php

require_once __DIR__ . '/../src/AgentConfigCopy.php';
require_once __DIR__ . '/../src/AgentEntrypoint.php';

exit(\Ssdev\AgentEntrypoint::main(array_slice($argv ?? [], 1)));
