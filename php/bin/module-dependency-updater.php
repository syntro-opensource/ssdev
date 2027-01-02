#!/usr/bin/env php
<?php

require_once __DIR__ . '/../src/ModuleConfig.php';
require_once __DIR__ . '/../src/ModuleProvisioning.php';
require_once __DIR__ . '/../src/ModuleDependencyUpdater.php';

exit(\Ssdev\ModuleDependencyUpdater::main(array_slice($argv ?? [], 1)));
