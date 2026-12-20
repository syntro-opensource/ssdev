# Module mode

## Provisioning entry points

`commands/moduleProvisioning.js` is a no-op outside module mode. In module mode it validates configuration and invokes `commands/moduleProvisioning.php` through the host container with an `ensure` or `update` action.

- `serve` and `run` request `ensure` before using the instance.
- `update-module-deps` requests `update`; normal startup does not update dependencies.
- `exec`, `print`, `pull`, `build`, and `down` do not provision the module instance.

## Storage and mounts

The module checkout is bind-mounted at `/workspace/module`. The generated Silverstripe instance is stored in the persistent `module_data` volume at `/var/www/html`; the database uses `db_data`.

`/var/www/html` is exclusively ssdev-managed in module mode. Do not override its mount or add mounts beneath it: provisioning and recovery can recursively remove their contents. Keep `/workspace/module` separate and intact. See [Module development](../developer/modules.md) for the complete user workflow and development-app layout.

## Dependencies and development apps

`module-deps` becomes `require-dev` configuration in the generated instance. `update-module-deps` regenerates that configuration from the saved recipe base and performs a full Composer update. The module's own root Composer development settings are not inherited.

Vendor Plugin resolves the path-repository symlink before deriving the public path, so it can expose `/workspace/module` under `_resources/dule`. Provisioning and subsequent `ensure` runs synchronize local module exposures to the Composer-installed path under the configured resources directory and remove matching incorrect symlinks without replacing unrelated paths. The actual Composer and Vendor Plugin behavior is covered by `docker/moduleResources.integration.test.js`.

`module-app` must be a non-empty relative path to a strict subdirectory of the module checkout. ssdev maintains the managed `/var/www/html/dev-app` link; it does not replace unrelated conflicts or run Silverstripe database builds automatically.

Relevant tests are `commands/moduleProvisioning.test.js`, `commands/unpublishedPorts.test.js`, and the module-mode cases in `cli.test.js`.
