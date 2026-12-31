# Configuration

## CLI and package configuration

`cli.js` defines global options with yargs and calls `.pkgConf('ssdev')`, so the root `package.json` can contain an `ssdev` object. The middleware normalizes raw CLI module options before handlers run, preserving explicit recipe, dependency, and app overrides without yargs array-merging package and CLI values. Agent containers receive those overrides separately from the effective base configuration. Global ssdev options must precede `agent`; after the agent name, the parser forwards native arguments and extracts only `--tty`/`--no-tty`, so native ssdev-style option names remain agent arguments.

The container-internal updater resolves configuration afresh from the mounted module `package.json` on every invocation. Package settings replace stale startup values, explicit CLI overrides retain precedence, and a missing `package.json` falls back to the supplied effective configuration without removing a managed development-app link.

Option names are defined in `cli.js`; image defaults and dynamic resolution live in `docker/imageResolution.js`. Module provisioning validates `module-deps` and `module-app` in `commands/moduleProvisioning.js`.

The container-side resolver is `Ssdev\ModuleConfig` in `php/src/ModuleConfig.php`, used by `Ssdev\ModuleDependencyUpdater`. It mirrors the host rules in `commands/moduleConfig.js` for package configuration, recipe defaults, fallback and explicit precedence, CLI override normalization, dotted dependency overrides, validation errors, and preserve-module-app behavior. Shared fixtures in `php/tests/fixtures/module-config.json` are tested by both `php/tests/ModuleConfigTest.php` and `commands/moduleConfig.test.js`; the latter also compares both implementations through `php/tests/support/moduleConfigBridge.php`.

`docker/imageResolution.js` is the single image-resolution and validation module. It resolves the host as `image-host:host-version` and each agent as `agent-image:(agent-version ?? host-version)` after yargs has merged defaults, `package.json`, and CLI values. Compose generation and project initialization call this module rather than maintaining separate image defaults. Defaults use `ghcr.io/syntro-opensource/ssdev-host` and the three GHCR agent repositories. A tagged legacy `image-host` supplies its tag when `host-version` is absent and no higher-precedence running instance label exists; combining both in one source is an error. Explicit Docker Hub and custom repositories remain unchanged. Agent image options accept repositories only, while version options accept Docker tags. Registry ports are parsed separately from tags.

`cli.js` keeps explicitly supplied global host options separate from the values
merged by yargs from `package.json`. Running instances carry the resolved host
tag and full image in `com.syntro.ssdev.host-version` and
`com.syntro.ssdev.host-image` labels. `docker/withComposeConfig.js` passes those
labels and the source metadata to `resolveHostWithPrecedence()`.

The precedence is: explicit CLI host version or tagged legacy CLI image;
running instance host version/image; project host version or tagged legacy
image; default `8.4-apache`. An explicit CLI repository overrides the running
repository, otherwise the running full image is reused. Explicit agent versions
never inherit or rewrite these values. Older instances without the labels retain
the previous configured/default fallback behavior.

## Compose composition

1. `docker/getRootComposeFile/` generates the base services, images, environment, ports, and volumes.
2. `docker/getComposeConfig/index.js` adds the project's `docker-compose.yml` when present.
3. `docker/withComposeConfig.js` adds agent-mode overrides when needed and selects the Compose project.

Later Compose files merge over earlier ones. Agent mode uses a temporary `!override` file for dynamic loopback ports and stable, path-derived volume names. Temporary files are removed in `finally` blocks.

See [Configuration](../developer/configuration.md) for user-facing options and [Module mode](module-mode.md) for module-specific validation.
