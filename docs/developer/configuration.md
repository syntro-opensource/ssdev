# Configuration

Run `ssdev --help` for the complete command-line reference. Options can also be set in the root `package.json` under the `ssdev` key, which makes project settings shareable with other developers.

```json
{
  "ssdev": {
    "image-host": "syntrocontainer/silverstripe-dev:8.0-apache-buster",
    "ports-host": ["8080:80"]
  }
}
```

A `package.json` file is sufficient; Node.js tooling is not required in the project.

## Global options

| Option | Default | Description |
| --- | --- | --- |
| `image-host` | `syntrocontainer/silverstripe-dev:8.4-apache` | Host container image. |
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

## Compose overrides

Add a `docker-compose.yml` file to the project root to override or extend the generated configuration. The project file is merged over ssdev's internal definition, so custom images, builds, services, and other service settings remain shareable.

See [Managing the host container](hostcontainer.md) and [Adding custom services](services.md) for examples and module-mode mount restrictions.
