# Configuration

## CLI and package configuration

`cli.js` defines global options with yargs and calls `.pkgConf('ssdev')`, so the root `package.json` can contain an `ssdev` object. The middleware normalizes raw CLI module options before handlers run, preserving explicit recipe, dependency, and app overrides without yargs array-merging package and CLI values. Agent containers receive those overrides separately from the effective base configuration. Global ssdev options must precede `agent`; after the agent name, the parser forwards native arguments and extracts only `--tty`/`--no-tty`, so native ssdev-style option names remain agent arguments.

The container-internal updater resolves configuration afresh from the mounted module `package.json` on every invocation. Package settings replace stale startup values, explicit CLI overrides retain precedence, and a missing `package.json` falls back to the supplied effective configuration without removing a managed development-app link.

Important defaults and option names are defined in `cli.js`; module provisioning validates `module-deps` and `module-app` in `commands/moduleProvisioning.js`.

## Compose composition

1. `docker/getRootComposeFile/` generates the base services, images, environment, ports, and volumes.
2. `docker/getComposeConfig/index.js` adds the project's `docker-compose.yml` when present.
3. `docker/withComposeConfig.js` adds agent-mode overrides when needed and selects the Compose project.

Later Compose files merge over earlier ones. Agent mode uses a temporary `!override` file for dynamic loopback ports and stable, path-derived volume names. Temporary files are removed in `finally` blocks.

See [Configuration](../developer/configuration.md) for user-facing options and [Module mode](module-mode.md) for module-specific validation.
