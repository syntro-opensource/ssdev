# Module mode

## Provisioning entry points

`commands/moduleProvisioning.js` is a no-op outside module mode. In module mode it validates configuration and invokes `Ssdev\ModuleProvisioning` from `php/src/ModuleProvisioning.php` through the host container with an `ensure` or `update` action.

- `serve` and `run` request `ensure` before using the instance.
- The host `update-module-deps` command requests `update`; normal startup does not update dependencies.
- `agent <name>` requests `ensure`, prepares the module volume for the non-root agent, and starts an `agent` Compose service depending on `host`.
- Inside a module-mode agent, `ssdev update-module-deps` delegates to `ssdev-update-module-deps`, a PHP executable backed by `Ssdev\ModuleDependencyUpdater`. It resolves configuration through `Ssdev\ModuleConfig`, builds the same `update` payload, and invokes `Ssdev\ModuleProvisioning::provision()` in-process using the mounted module checkout and `module_data` volume. The proxy refuses project mode; the updater refuses outside module-mode agents, rejects arguments, and does not require host Docker access. It re-reads `package.json` for every update, applies explicit CLI overrides, supports a missing `package.json`, and requires an initialized instance.
- Fresh initialization runs Composer in a named `project` child of a temporary directory inside the managed volume, then moves all files, including dotfiles, into the root. The active `.ssdev-provision.lock` is never removed or replaced, and Composer never receives a non-empty target.
- Host and agent provisioning share the `.ssdev-provision.lock` `flock()` around initialization, updates, and permission preparation. The lock is released in `finally` or by process termination and is never held for the whole agent session.
- The agent base image bakes the structured PHP helper tree under `/opt/ssdev/php` and exposes the updater as `/usr/local/bin/ssdev-update-module-deps`, symlinked to `/opt/ssdev/php/bin/module-dependency-updater.php`. Module-mode agent services live-mount the host `php/` tree read-only over `/opt/ssdev/php`, replacing the previous individual provisioner, configuration, and updater mounts; this keeps helpers compatible with the installed ssdev version instead of relying on a mutable image tag. Project-mode agents use the baked tree.
- The `ssdev` proxy itself is baked into the shared agent base image at `/usr/local/bin/ssdev`; it is not live bind-mounted. Proxy changes therefore require rebuilding and republishing the base and derived agent images.
- The proxy accepts no additional `update-module-deps` arguments. Configuration comes from the module manifest and the environment captured at agent launch; host CLI options are not parsed by the proxy.
- `exec`, `print`, `pull`, `build`, and `down` do not provision the module instance.

## Storage and mounts

The module checkout is bind-mounted at `/workspace/module`. The generated Silverstripe instance is stored in the persistent `module_data` volume at `/var/www/html`; the database uses `db_data`. Module-mode agents receive both mounts, with `/workspace/module` as their working directory. The host prepares `module_data` for the agent's supplementary GID 33 so the non-root agent can update the instance. Agent preparation clears the managed root's sticky bit, which otherwise prevents replacing webserver-owned Composer files. After dependency updates, only managed Composer metadata, `vendor/` paths, and the configured Silverstripe resources directory are prepared again; resource symlinks are not followed. Configurations resolving to `public/assets` and symlinked `public` directories are rejected before recursive permission changes, and unrelated assets and the managed `dev-app` link are preserved. Agent services retain the Silverstripe environment variables while excluding Apache-specific settings and host passwd mounts. Linux agents use the host UID/GID and do not receive the host `/etc/passwd`, Docker socket, or home directory. A root Linux host is rejected because it cannot guarantee writable bind mounts for the non-root agent.

`/var/www/html` is exclusively ssdev-managed in module mode. Do not override its mount or add mounts beneath it: provisioning and recovery can recursively remove their contents. Keep `/workspace/module` separate and intact. See [Module development](../developer/modules.md) for the complete user workflow and development-app layout.

## Dependencies and development apps

A module development dependency is declared in both the module `composer.json` under `require-dev` and the module `package.json` under `ssdev.module-deps`, with consistent constraints. After changing either declaration, update both lists. `module-deps` becomes `require-dev` configuration in the generated instance. `update-module-deps` synchronizes `ssdev.module-deps` from the saved recipe base and performs a full Composer update; Composer reads the module's `composer.json` requirements itself. The managed application does not otherwise inherit the module's root Composer development settings.

The generated application's `/var/www/html/vendor/bin` is appended to the agent `PATH` after the inherited system paths, so existing system and agent executables retain precedence. `ssdev-update-module-deps` installs binaries there, so newly added tools are discoverable in the existing agent session without restarting it. The module checkout's `vendor/bin` is not added implicitly; agents can still invoke it explicitly. The agent remains in `/workspace/module`; use `ssdev exec -- <command>` (or `ssdev run -- <command>`) to execute in `/var/www/html` without changing that default directory. The child receives `PWD=/var/www/html` while `SSDEV_PROJECT_DIR` remains `/workspace/module` and the caller's directory and environment are otherwise preserved.

Vendor Plugin resolves the path-repository symlink before deriving the public path, so it can expose `/workspace/module` under `_resources/dule`. Provisioning and subsequent `ensure` runs synchronize local module exposures to the Composer-installed path under the configured resources directory and remove matching incorrect symlinks without replacing unrelated paths. The actual Composer and Vendor Plugin behavior is covered by `docker/moduleResources.integration.test.js`.

`module-app` must be a non-empty relative path to a strict subdirectory of the module checkout. ssdev maintains the managed `/var/www/html/dev-app` link; it does not replace unrelated conflicts or run Silverstripe database builds automatically.

Relevant tests are `php/tests/ModuleProvisioningTest.php`, `php/tests/ModuleDependencyUpdaterTest.php`, `commands/moduleProvisioning.test.js`, `commands/unpublishedPorts.test.js`, and the module-mode cases in `cli.test.js`.
