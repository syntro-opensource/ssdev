# Managing the Host Container

By default, ssdev uses the [ghcr.io/syntro-opensource/ssdev-host:8.4-apache](https://github.com/syntro-opensource/ssdev/pkgs/container/ssdev-host)
container to serve your project. The published GHCR packages are public and
support anonymous pulls. Its sources are maintained in
`docker/silverstripe-dev/`; the shared agent images inherit the same host
runtime. See [the container image guide](../agents/coding-agent-images.md) for
the build hierarchy, runtime matrix, tags, and publishing policy.

In project mode, the repository is mounted at `/var/www/html`. In module mode,
the generated Silverstripe instance is mounted there and the module repository is
mounted at `/workspace/module`. The host service works from `/var/www/html` in
module mode. Its image must include PHP and Composer, serve `/var/www/html/public`,
and support the symlinks used by Composer and the Silverstripe Vendor Plugin.
When `module-app` is configured, ssdev also creates a container-internal
`/var/www/html/dev-app` symlink to a directory under `/workspace/module`.
For a sticky, world-writable instance directory, ssdev aligns its managed link's
owner with the directory owner so Linux protected-symlink rules do not prevent
the webserver from discovering the development app. Existing managed links are
repaired on the next module-mode start; the module source is not changed.
See [module development](modules.md) for the full volume layout and requirements.

> **Module-mode mount restriction:** `/var/www/html` must remain the exclusively
> ssdev-managed `module_data` volume. Do not override that mount or add custom
> bind mounts or volumes anywhere beneath `/var/www/html`: initialization and
> incomplete-installation recovery can recursively remove their contents. Keep
> `/workspace/module` as the separate, intact module source mount. Other mounts
> outside the managed runtime and additional services remain supported.

The default Apache image runs as `www-data` (UID/GID 33), including normal host
processes, ordinary Composer commands, and Apache workers. In module mode, ssdev
invokes only its provisioning commands as root so it can prepare managed
Composer, vendor, and resource paths and the `public/assets` tree for the
webserver and coding agent. Normal startup and dependency updates do not
recursively repair existing asset permissions. Symlinks in the asset tree are
not followed. Custom images must ensure their webserver can write to
`public/assets` and the Silverstripe temporary directory; Apache images using a
different worker can set `APACHE_RUN_USER` in the host service environment.
Automatic ownership repair requires PHP's POSIX extension and root provisioning
(or, for direct custom invocations, the configured Apache user); other non-root
provisioning users need writable managed paths.

If you have different requirements, you can influence the way your application
is served in two ways:

## Use a Prebuilt Custom Container
You can tell ssdev to use any container you like by supplying its repository and
Docker tag separately:
```
ssdev --image-host ghcr.io/syntro-opensource/ssdev-host --host-version 8.3-apache up
```
The effective image is `ghcr.io/syntro-opensource/ssdev-host:8.3-apache`. The
equivalent `package.json` configuration is:
```json
{
  "ssdev": {
    "image-host": "ghcr.io/syntro-opensource/ssdev-host",
    "host-version": "8.3-apache"
  }
}
```
You can add a `package.json` file even if you do not use any Node.js tooling in your project.
> The same works with the `image-db` option for the database, allowing you to use
> a postgres db for example.

The host tag also becomes the default tag for Pi, Copilot CLI, and OpenCode, keeping
their PHP runtime aligned with the host. Set `pi-version`, `copilot-version`, or
`opencode-version` to select an explicit agent tag instead. When reusing a running
instance, an explicit CLI host option wins, then the instance's host-version and
full-image labels, then project configuration, then the default. This prevents an
agent invocation from silently selecting a different host image. See
[Configuration](configuration.md#image-resolution) for custom agent repositories,
legacy tagged `image-host` compatibility, precedence, and migration examples.

## Build your own Container
When there is no prebuilt container and you do not want to host one, you can
instruct ssdev to build the host image (or any other service) via a custom
`docker-compose.yml`. The values in this file are merged **over** the internal
definition. This allows you to customize **any** aspect of your development
environment while still sharing it with your colleagues.

As an example, if you want to build your host container from a `Dockerfile`
supplied in your project:

```yml
version: "3.7"
services:
  host:
    image: php-shib
    build:
      context: .
      target: target-step
    init: true
```

If you use `ssdev up` for the first time, the image should be built automatically.
If you have made changes to your `Dockerfile`, you can rebuild it using:
```
ssdev build
```

Custom Compose overrides continue to merge over ssdev's generated configuration in
both modes. In module mode, follow the mount restriction above when overriding
the host service.
