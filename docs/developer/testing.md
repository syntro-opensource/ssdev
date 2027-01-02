# Executing Test Commands

> **Note**: if you use a different container than the default, the composer parts only
> apply if you have composer built-in

ssdev allows you to execute commands using the `exec` and `run` commands. For
for tests, we prefer the `run` command, as it executes the command in a fresh
container.

Both commands pass through input and output and return the status reported by
Docker Compose without adding an ssdev error message. Errors before the Compose
command starts, such as provisioning or instance discovery failures, are still
reported by ssdev.

You can execute any test command like so:

```
ssdev run -- vendor/bin/phpunit
```

If your test-commands get longer (like the PHPStan one), you can use
composer to abbreviate the command:

```js
// composer.json
{
    //...
    "scripts": {
        "phpstan": "vendor/bin/phpstan analyse app/src --memory-limit=1G -c phpstan.neon -a vendor/syntro/silverstripe-phpstan/bootstrap.php --no-ansi --level 4",
    }
}

```
Then, simply use composer to execute the test:
```
ssdev run -- composer phpstan
```

## Testing modules

In module mode, the generated Silverstripe instance is the command's working
directory (`/var/www/html`), while the checked-out module is available at
`/workspace/module`. Declare tools such as PHPStan or PHPUnit in both the module
`composer.json` under `require-dev` and `package.json` under `ssdev.module-deps`,
with consistent constraints. Update both after changes and run
`ssdev update-module-deps` to synchronize the package list into the generated
application; Composer reads the module's `composer.json` requirements itself.
For example:

```json
{
    "ssdev": {
        "mode": "module",
        "module-deps": {
            "phpstan/phpstan": "^2"
        }
    }
}
```

Then run tools against the mounted module source:

```
ssdev run -- vendor/bin/phpstan analyse /workspace/module/src
```

Use `ssdev update-module-deps` after changing the tool list or module Composer
dependencies. See [module development](modules.md) for the complete workflow.

For development-only page types, mock services, configuration, or templates,
configure an optional `module-app`. Its source remains under `/workspace/module`
and is linked into the instance at `/var/www/html/dev-app`. See the
[development app setup](modules.md#optional-development-app) for the required
manifest exclusion and Composer autoload isolation.

## Container development tests

The consolidated GHCR host and agent images have platform smoke tests and opt-in
real Docker integration tests. CI builds and smoke-tests AMD64 and ARM64 natively
without registry pulls during smoke testing, then creates multi-platform
manifests from validated build digests only after both architectures pass. Smoke
containers use `--pull=never` when `SSDEV_SMOKE_PULL=0`, so missing local images fail
without registry access. Publishing retries may combine matching artifacts from
different attempts; outdated workflow commits skip rolling-tag promotion but retain
build-specific manifests. The one-time visibility setup requires all five GHCR
packages to be **Public**. The published `8.4-apache` images have been verified
with anonymous pulls on both architectures using a clean Docker configuration.
See
[the agent testing guide](../agents/testing.md#container-image-validation) for
commands, exact build-specific image overrides, supported platforms, and the
public visibility steps. The authoritative PHP build matrix is
[`docker/php-versions.json`](../../docker/php-versions.json), not a CLI allowlist.

## Repository PHP checks

The repository's own container utilities live under `php/src` (`Ssdev\` classes)
and `php/bin` (entry points), with tests under `php/tests`. They use the `test`
PHP version in [`docker/php-versions.json`](../../docker/php-versions.json)
(currently 8.2), which must be one of `versions`.

Run PHPUnit, PHPCS, PHPCBF, and PHP lint locally with:

```sh
npm run phpunit
npm run phpcs
npm run phpcbf
npm run phplint
```

Each npm script uses `docker/php-tool.sh` to start the matching host image as the
invoking user, with writable `HOME` and `COMPOSER_HOME` directories so the
bind-mounted checkout and generated files keep host ownership on Linux and
macOS. The host image includes the `pcntl` extension required by the container
proxy tests. `npm run phplint` lints every PHP file under `php/` and skips
Composer dependency installation. After a local `composer install`, use
`composer test`, `composer phpcs`, or `composer phpcbf` directly, for example
`composer test -- --filter ModuleConfigTest` for a focused PHPUnit run.

In CI, `.github/workflows/linter.yml` prepares and validates the matrix, exports
the configured test PHP version, and runs PHP lint, PHPUnit (with `pcntl`), and
PHPCS jobs against that version via `shivammathur/setup-php@v2`. PHPUnit and
PHPCS install dependencies from `composer.lock` before running.
