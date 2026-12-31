#!/usr/bin/env php
<?php

require_once __DIR__ . '/../src/ContainerProxy.php';

exit(\Ssdev\ContainerProxy::main(array_slice($argv ?? [], 1)));
