# Configuration

Run `ssdev --help` for the complete command-line reference. Options can also be set in the root `package.json` under the `ssdev` key, which makes project settings shareable with other developers.

```json
{
  "ssdev": {
    "image-host": "syntrocontainer/silverstripe-dev",
    "host-version": "8.3-apache",
    "pi-image": "syntrocontainer/ssdev-agent-pi",
    "pi-version": "1.10.0-8.3-apache",
    "copilot-image": "syntrocontainer/ssdev-agent-copilot",
    "opencode-image": "syntrocontainer/ssdev-agent-opencode",
    "ports-host": ["8080:80"]
  }
}
```

A `package.json` file is sufficient; Node.js tooling is not required in the project.

## Global options

| Option | Default | Description |
| --- | --- | --- |
| `image-host` | `syntrocontainer/silverstripe-dev` | Host image repository, without a tag. A legacy tagged value is still accepted. |
| `host-version` | `8.4-apache` | Complete Docker tag for the host and, by default, each agent. |
| `pi-image` | `syntrocontainer/ssdev-agent-pi` | Pi agent image repository, without a tag. |
| `pi-version` | unset; inherits `host-version` | Explicit Pi agent Docker tag. |
| `copilot-image` | `syntrocontainer/ssdev-agent-copilot` | Copilot CLI agent image repository, without a tag. |
| `copilot-version` | unset; inherits `host-version` | Explicit Copilot CLI agent Docker tag. |
| `opencode-image` | `syntrocontainer/ssdev-agent-opencode` | OpenCode agent image repository, without a tag. |
| `opencode-version` | unset; inherits `host-version` | Explicit OpenCode agent Docker tag. |
| `image-db` | `mysql:8-oracle` | Database container image. |
| `tz` | `Europe/Zurich` | Timezone for host and database containers. |
| `ss-env-type` | `dev` | Environment type: `dev`, `test`, or `live`. |
| `mode` | `project` | `project` or `module`. |
| `recipe` | `silverstripe/installer:^6` | Composer recipe used in module mode. |
| `module-deps` | `{}` | Additional Composer development dependencies for module mode. |
| `module-app` | unset | Relative path to a development app inside the module. |
| `ports-host` | `80:80` | Ports published from the host container. |
| `ports-db` | `3306:3306` | Ports published from the database container. |

See [Module development](modules.md#configuration) for module-specific settings and constraints.

## Image resolution

The effective host image is `<image-host>:<host-version>`. Each agent image is
`<agent-image>:<agent-version>`, where an unset agent version dynamically
inherits the effective `host-version` after project configuration and CLI
arguments have been merged. For example, `host-version: 8.3-apache` selects
`syntrocontainer/ssdev-agent-pi:8.3-apache`,
`syntrocontainer/ssdev-agent-copilot:8.3-apache`, and
`syntrocontainer/ssdev-agent-opencode:8.3-apache` by default.

Image options contain repositories without Docker tags; version options contain
complete tags. An explicit agent version is used verbatim, even when it does not
match the host version, and ssdev never adds the agent name to a tag. Custom
repositories and registry ports are supported:

```json
{
  "ssdev": {
    "host-version": "8.4-apache",
    "pi-image": "myregistry.example.com:5000/custom-pi",
    "pi-version": "development"
  }
}
```

This produces `myregistry.example.com:5000/custom-pi:development`. ssdev
validates repositories and tags locally; it does not query a registry or infer
PHP versions from image names or metadata.

### Legacy tagged hosts and migration

Existing configurations such as
`"image-host": "syntrocontainer/silverstripe-dev:8.0-apache-buster"` continue to
work when `host-version` is not set. The existing reference is preserved and
`8.0-apache-buster` is also used for automatic agent tag selection. Migrate to
the independent options with:

```json
{
  "ssdev": {
    "image-host": "syntrocontainer/silverstripe-dev",
    "host-version": "8.0-apache-buster"
  }
}
```

Within one configuration source, setting both a tagged `image-host` and an
explicit `host-version` is rejected. Remove the tag from `image-host`, or omit
`host-version` to retain the legacy form. Values from different sources are
resolved independently by the precedence below. A colon in a registry hostname
(for example `registry.example.com:5000`)
is not treated as a tag. Agent image options must never contain tags.

When ssdev reuses a running instance, it records the effective host tag and full
host image in the `com.syntro.ssdev.host-version` and
`com.syntro.ssdev.host-image` container labels. Host version precedence is:

1. an explicit global CLI `--host-version`, or a tagged legacy CLI
   `--image-host`/`-h`;
2. the running instance's host-version label (or the tag in its host-image
   label);
3. the project configuration's `host-version` or tagged legacy `image-host`;
4. the default `8.4-apache`.

An explicit CLI image repository overrides the running repository; otherwise the
running full image is reused so an agent command does not generate a different
host configuration. Project settings apply when no running instance label is
available. Explicit agent versions always remain verbatim. Instances created by
older versions without these labels continue to use the normal configured/default
resolution.

The default agent tags inherit the host PHP runtime so project dependencies and
development tools can use the same runtime. The authoritative container build
matrix is [`docker/php-versions.json`](../../docker/php-versions.json); the
upstream reference is the
[container build workflow](https://github.com/syntro-opensource/workflows/blob/master/.github/workflows/internal_build_containers.yml).
It is not an ssdev allowlist, and additional PHP versions can be used without an
ssdev release.

**Publishing note:** the unified container workflow publishes rolling
`<host-version>` and version-specific `<agent-version>-<host-version>` agent
tags according to its branch policy. Regular Silverstripe runtime tags remain
with the upstream workflows repository until the consolidated implementation
reaches `master`; feature-branch host builds use isolated build-specific tags.
New agent tags are available only after a successful publishing run. Explicit
overrides remain available for custom or already published images. See
[the container image guide](../agents/coding-agent-images.md#tags-and-publishing).

## Compose overrides

Add a `docker-compose.yml` file to the project root to override or extend the generated configuration. The project file is merged over ssdev's internal definition, so custom images, builds, services, and other service settings remain shareable.

See [Managing the host container](hostcontainer.md) and [Adding custom services](services.md) for examples and module-mode mount restrictions.
