# Configuration

## CLI and package configuration

`cli.js` defines global options with yargs and calls `.pkgConf('ssdev')`, so the root `package.json` can contain an `ssdev` object. The middleware normalizes raw CLI module options before handlers run, preserving explicit recipe, dependency, and app overrides without yargs array-merging package and CLI values. Agent containers receive those overrides separately from the effective base configuration. Global ssdev options must precede `agent`; after the agent name, the parser forwards native arguments and extracts only `--tty`/`--no-tty`, so native ssdev-style option names remain agent arguments.

The container-internal updater resolves configuration afresh from the mounted module `package.json` on every invocation. Package settings replace stale startup values, explicit CLI overrides retain precedence, and a missing `package.json` falls back to the supplied effective configuration without removing a managed development-app link.

Option names are defined in `cli.js`; image defaults and dynamic resolution live in `docker/imageResolution.js`. Module provisioning validates `module-deps` and `module-app` in `commands/moduleProvisioning.js`.

`docker/imageResolution.js` is the single image-resolution and validation module. It resolves the host as `image-host:host-version` and each agent as `agent-image:(agent-version ?? host-version)` after yargs has merged defaults, `package.json`, and CLI values. Compose generation and project initialization call this module rather than maintaining separate image defaults. A tagged legacy `image-host` supplies its tag when `host-version` is absent; combining both is an error. Agent image options accept repositories only, while version options accept Docker tags. Registry ports are parsed separately from tags.

Running instances carry the resolved host tag in `com.syntro.ssdev.host-version`.
When a later command has no explicit project/CLI host version or legacy tagged
host, `docker/withComposeConfig.js` reuses that label before image resolution.
Explicit host settings override the label; explicit agent versions never do.
Older instances without the label retain the previous fallback behavior.

## Compose composition

1. `docker/getRootComposeFile/` generates the base services, images, environment, ports, and volumes.
2. `docker/getComposeConfig/index.js` adds the project's `docker-compose.yml` when present.
3. `docker/withComposeConfig.js` adds agent-mode overrides when needed and selects the Compose project.

Later Compose files merge over earlier ones. Agent mode uses a temporary `!override` file for dynamic loopback ports and stable, path-derived volume names. Temporary files are removed in `finally` blocks.

See [Configuration](../developer/configuration.md) for user-facing options and [Module mode](module-mode.md) for module-specific validation.
