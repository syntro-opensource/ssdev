#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: docker/php-tool.sh <composer-script> [args...]" >&2
  exit 2
fi

php_version="$(node -p "require('./docker/php-versions.json').test")"
image="ghcr.io/syntro-opensource/ssdev-host:${php_version}-apache"

exec docker run --rm \
  --user "$(id -u):$(id -g)" \
  -e COMPOSER_ALLOW_SUPERUSER=1 \
  -e HOME=/tmp/ssdev-home \
  -e COMPOSER_HOME=/tmp/ssdev-composer \
  -v "${PWD}:/workspace/module" \
  -w /workspace/module \
  "$image" \
  sh -ec '
    mkdir -p "$HOME" "$COMPOSER_HOME"
    composer install --no-interaction --prefer-dist
    composer "$@"
  ' sh "$@"
