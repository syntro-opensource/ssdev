# Architecture

## Container images

`docker/silverstripe-dev/` provides the PHP/Apache/Composer host image.
`docker/agents/base.Dockerfile` inherits that exact image and adds shared agent
tooling, including the structured PHP container utility tree under
`/opt/ssdev/php` (`php/src` classes and `php/bin` entry points) with
`/usr/local/bin/ssdev` symlinked to the container proxy entry and
`/usr/local/bin/ssdev-update-module-deps` symlinked to its updater entry;
the Pi, Copilot CLI, and OpenCode Dockerfiles inherit the shared base.
`docker/php-versions.json` is the single build matrix and the source of the
configured test PHP version, and `.github/workflows/docker-images.yml` coordinates builds, smoke tests, and GHCR tags.
It builds AMD64 and ARM64 natively with local parent images and smoke tests,
then combines both validated architectures into multi-platform manifests from
recorded image digests before regular-tag promotion. See
[coding agent images](coding-agent-images.md) for local builds and publishing.

## Request flow

- `cli.js` is the executable entry point. It defines yargs options and commands, loads the `ssdev` package configuration, and proxies command exit statuses.
- `commands/index.js` exports the command handlers. Most handlers use `docker/withComposeConfig.js` to discover the current instance and build a Compose configuration.
- `docker/getRootComposeFile/` creates a temporary base Compose file. `docker/getComposeConfig/index.js` appends the project's optional `docker-compose.yml`. Coding-agent commands add a dedicated `agent` service with mode-specific mounts, working directory, and a `host` dependency; module agents also receive the container-internal dependency updater. Its environment includes `SSDEV_MODE`, project/app/vendor/bin
  paths, and `SSDEV_APP_URL=http://host`, derived from the effective mode; its
  existing mode-specific `working_dir` is unchanged. The baked
  `/usr/local/bin/ssdev-agent-entrypoint` shell shim delegates to
  `Ssdev\AgentEntrypoint` in `php/src/AgentEntrypoint.php`, which uses
  `Ssdev\AgentConfigCopy` for configuration copying, selects static
  project/module instructions solely by `SSDEV_MODE`, prepares the disposable
  native file without following symlinks, and replaces itself with the target
  command using `pcntl_exec`. The container-internal proxy is
  `Ssdev\ContainerProxy` in `php/src/ContainerProxy.php` with
  `php/bin/container-proxy.php` as its executable entry. For `run` and `exec`, it
  changes to the effective `SSDEV_APP_DIR` and replaces itself with the target
  using `pcntl_exec`, so the target inherits the effective `PWD`, controlling
  terminal, job control, and native signals/statuses without a child-process or
  signal-forwarding layer. PHP ZTS builds (PHP 8.6 images) keep `chdir()` virtual,
  so the proxy's `pcntl_exec` target is a `/bin/sh` shim that performs the real
  `cd` and `exec`s the target in the same process. `SSDEV_PROJECT_DIR` and the caller's directory remain
  unchanged; the proxy handles URL, help, unsupported-command errors, and module
  updater delegation without Docker access.
- `docker/withComposeConfig.js` handles instance discovery, Compose project selection, agent-mode overrides, and temporary-file cleanup.
- `docker/execComposeWithTTY/` spawns `docker compose`, inherits standard streams, and can return exit codes and signals to the CLI.
- `docker/instance.js` finds instances through Compose ownership/mode labels and the real working-directory path, ignores unrelated Compose projects before ambiguity checks, rejects another directory's project, then inspects published ports and formats URLs. Labels distinguish user/agent instances from project/module development mode. When mode metadata is absent, the previous project-name detection determines agent mode while ownership and canonical path are still validated; unlabeled legacy projects also require their effective Compose name to match. An ownership marker alone never implies agent mode.

## Lifecycle

`commands/serve.js` takes a per-directory lock, ensures module provisioning, starts the host service, and prints the discovered web URL. `run` also ensures provisioning but uses a fresh container; `exec` requires an already running container. `down` can discover stopped instances and optionally remove volumes.

`commands/status.js` and `commands/wait.js` use `docker/readiness.js` for read-only lifecycle and readiness inspection. Readiness probes are implemented by `Ssdev\ReadinessProbe` in `php/src/ReadinessProbe.php`, with `php/bin/readiness-probe.php` as the thin dispatcher. Host readiness reads both files from the checkout and passes their concatenated inline PHP source to `php -r` inside the host container, so no host mounts are required. Discovery includes stopped containers but retains the ownership checks in `docker/instance.js`. Readiness separately evaluates required containers (including individual failed services and active replacements), configured health, absolute-deadline HTTP reachability capped by both per-check and overall limits, database TCP connectivity, and module initialization files. Failed or unhealthy states short-circuit later probes; an expired check remains pending and prevents subsequent probes. HTTP error responses count as reachable; probes never invoke provisioning or service lifecycle commands. PHP probes return explicit expected states, while unexpected Docker execution failures remain query errors. Module inspection takes a read-only shared non-blocking provisioning lock and never creates the lock. `wait` uses the same evaluation with per-check deadlines and returns exit code 2 on timeout; `--timeout 0` performs one complete inspection without polling.

Module provisioning is implemented by `commands/moduleProvisioning.js` and `Ssdev\ModuleProvisioning` in `php/src/ModuleProvisioning.php`, with `php/bin/module-provisioning.php` as the thin inline entry. The JavaScript side validates options and passes a base64-encoded JSON payload to PHP through `docker compose run`. Host provisioning reads both PHP files through `docker/phpSource.js` and passes the concatenated inline source to `php -r`, so no host mounts are required. The provisioning class also exposes an in-process payload entry point and can be executed directly. The container updater is `Ssdev\ModuleDependencyUpdater` in `php/src/ModuleDependencyUpdater.php`, with `php/bin/module-dependency-updater.php` as its executable entry; it resolves configuration with `Ssdev\ModuleConfig` and calls `Ssdev\ModuleProvisioning::provision()` in-process. Module-mode agents live-mount the host `php/` tree read-only over the baked `/opt/ssdev/php` tree; project-mode agents use the baked tree. PHP serializes host and agent provisioning with `.ssdev-provision.lock`; startup serialization in `docker/withInstanceLock.js` is separate and is not held for an agent session. See [ADR-0001](../adr/0001-php-only-container-utilities.md) for the PHP-only container utility decision, delivery trade-offs, and replaced mount paths.

## Agent isolation

`docker/agentProjectName.js` derives a stable project name from the real working-directory path. `docker/withComposeConfig.js` adds agent-specific port and volume overrides. `docker/withInstanceLock.js` serializes startup for a working directory.

See [Module mode](module-mode.md) for provisioning invariants and [Commands](commands.md) for handler-specific behavior.
