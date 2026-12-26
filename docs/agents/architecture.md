# Architecture

## Container images

`docker/silverstripe-dev/` provides the PHP/Apache/Composer host image.
`docker/agents/base.Dockerfile` inherits that exact image and adds shared agent
tooling, including the container-internal `ssdev` proxy at
`/usr/local/bin/ssdev`; the Pi, Copilot CLI, and OpenCode Dockerfiles inherit the
shared base.
`docker/php-versions.json` is the single build matrix, and
`.github/workflows/docker-images.yml` coordinates builds, smoke tests, and GHCR tags.
It builds AMD64 and ARM64 natively with local parent images and smoke tests,
then combines both validated architectures into multi-platform manifests from
recorded image digests before regular-tag promotion. See
[coding agent images](coding-agent-images.md) for local builds and publishing.

## Request flow

- `cli.js` is the executable entry point. It defines yargs options and commands, loads the `ssdev` package configuration, and proxies command exit statuses.
- `commands/index.js` exports the command handlers. Most handlers use `docker/withComposeConfig.js` to discover the current instance and build a Compose configuration.
- `docker/getRootComposeFile/` creates a temporary base Compose file. `docker/getComposeConfig/index.js` appends the project's optional `docker-compose.yml`. Coding-agent commands add a dedicated `agent` service with mode-specific mounts, working directory, and a `host` dependency; module agents also receive the container-internal dependency updater. Its environment includes `SSDEV_MODE`, project/app/vendor/bin
  paths, and `SSDEV_APP_URL=http://host`, derived from the effective mode; its
  existing mode-specific `working_dir` is unchanged. The Bash entrypoint uses
  `cd -P` and `exec -- "$@"`, so the target inherits the effective `PWD`,
  controlling terminal, job control, and native signals/statuses without a
  child-process or signal-forwarding layer. `SSDEV_PROJECT_DIR` and the caller's
  directory remain unchanged; the Node helper only handles URL, help, and errors.
- `docker/withComposeConfig.js` handles instance discovery, Compose project selection, agent-mode overrides, and temporary-file cleanup.
- `docker/execComposeWithTTY/` spawns `docker compose`, inherits standard streams, and can return exit codes and signals to the CLI.
- `docker/instance.js` finds instances through Compose ownership/mode labels and the real working-directory path, ignores unrelated Compose projects before ambiguity checks, rejects another directory's project, then inspects published ports and formats URLs. Labels distinguish user/agent instances from project/module development mode. When mode metadata is absent, the previous project-name detection determines agent mode while ownership and canonical path are still validated; unlabeled legacy projects also require their effective Compose name to match. An ownership marker alone never implies agent mode.

## Lifecycle

`commands/serve.js` takes a per-directory lock, ensures module provisioning, starts the host service, and prints the discovered web URL. `run` also ensures provisioning but uses a fresh container; `exec` requires an already running container. `down` can discover stopped instances and optionally remove volumes.

`commands/status.js` and `commands/wait.js` use `docker/readiness.js` for read-only lifecycle and readiness inspection. Discovery includes stopped containers but retains the ownership checks in `docker/instance.js`. Readiness separately evaluates required containers (including individual failed services and active replacements), configured health, absolute-deadline HTTP reachability capped by both per-check and overall limits, database TCP connectivity, and module initialization files. Failed or unhealthy states short-circuit later probes; an expired check remains pending and prevents subsequent probes. HTTP error responses count as reachable; probes never invoke provisioning or service lifecycle commands. PHP probes return explicit expected states, while unexpected Docker execution failures remain query errors. Module inspection takes a read-only shared non-blocking provisioning lock and never creates the lock. `wait` uses the same evaluation with per-check deadlines and returns exit code 2 on timeout; `--timeout 0` performs one complete inspection without polling.

Module provisioning is implemented by `commands/moduleProvisioning.js` and `commands/moduleProvisioning.php`. The JavaScript side validates options and passes a base64-encoded JSON payload to PHP through `docker compose run`. PHP serializes host and agent provisioning with `.ssdev-provision.lock`; startup serialization in `docker/withInstanceLock.js` is separate and is not held for an agent session.

## Agent isolation

`docker/agentProjectName.js` derives a stable project name from the real working-directory path. `docker/withComposeConfig.js` adds agent-specific port and volume overrides. `docker/withInstanceLock.js` serializes startup for a working directory.

The Compose agent service pins `entrypoint: ['/usr/local/bin/ssdev-agent']` and bind-mounts `docker/agents/ssdev-agent.sh` plus `docker/agents/agentStart.js`/`agentContext.js` read-only from the installed package (module-provisioner pattern, so stale or custom images cannot miss them). The wrapper runs `agentStart.js`, which renders `agentContext.js` output from the six `SSDEV_*` runtime variables (the app URL is validated) into container-local instruction files under `TMPDIR`, then injects them per agent: Pi gets up to three `--append-system-prompt` flags (user global and project `.pi/APPEND_SYSTEM.md` are re-added because Pi never combines sources; the project file is skipped for `--no-approve`; management subcommands are exempt), Copilot gets a prepended `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` entry (`*.instructions.md`), OpenCode a merged `OPENCODE_CONFIG` copy (JSONC input supported, written 0600). Generation or install failures abort the wrapper with exit 1 before the CLI starts. Nothing is written into the mounted repository; symlinked path components and bind-mount aliases of the mounted directories (device+inode identity) are refused. The wrapper reads the `agentStart.js` path from `SSDEV_AGENT_START_JS` only as a test seam; production always uses the mounted default.

See [Module mode](module-mode.md) for provisioning invariants and [Commands](commands.md) for handler-specific behavior.
