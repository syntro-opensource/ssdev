# Developing Silverstripe Modules

Module mode lets you develop a standalone Silverstripe module without adding a
Silverstripe application structure to the module repository. ssdev creates a
separate Silverstripe instance in Docker and installs the checked-out module as a
Composer path dependency. The module remains an ordinary Composer package and can
still be developed with a conventional LAMP stack or another environment.

## Configuration

Add this to the module repository's `package.json`:

```json
{
    "ssdev": {
        "mode": "module",
        "recipe": "silverstripe/installer:^6",
        "module-deps": {
            "phpstan/phpstan": "^2"
        }
    }
}
```

The available settings are:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `mode` | string | `project` | Select `project` or `module`. |
| `recipe` | string | `silverstripe/installer:^6` in module mode | Composer project used to create the managed instance. |
| `module-deps` | object | `{}` | Package names and version constraints installed as the instance's `require-dev`. |
| `module-app` | string | unset | Optional path to a development app, relative to the module repository. |

The module's root `composer.json` must have a valid Composer package `name`.
Choose a recipe compatible with the Silverstripe version required by the module,
and use a host image with a compatible PHP version, Composer, an Apache document
root at `/var/www/html/public`, and working filesystem symlinks. The default host
image is configured by ssdev; a project can select another repository with
`image-host` and its tag with `host-version`. Coding agents inherit that host tag
unless an explicit agent version is configured.

## Instance and source layout

The current working directory is mounted at `/workspace/module`. The generated
Silverstripe project is stored in the persistent `module_data` Docker volume and
mounted at `/var/www/html`; this is the host service's working directory. The
database remains in its separate `db_data` volume. Composer installs the module
from `/workspace/module` using a path repository with symlinks, so PHP source,
configuration, templates, and other module files remain directly editable in the
repository. Composer's autoloader and Silverstripe's module discovery use that
installed package link. Exposed frontend resources are symlinked according to
the installed package path, normally under
`public/_resources/vendor/<vendor>/<module>/`. The generated project's
`extra.resources-dir` can change `_resources`.

> **Important: `/var/www/html` is exclusively managed by ssdev in module mode.**
> Do not override its `module_data` mount or add bind mounts or other volumes
> anywhere beneath `/var/www/html`. Initial provisioning and recovery from an
> incomplete initialization can recursively remove its contents, including files
> exposed by custom mounts. Keep the module source mount at `/workspace/module`
> separate and intact. Additional services and mounts outside `/var/www/html`
> remain supported, subject to the other module-mode requirements.

The module repository does not need ssdev-specific files beyond the optional
`package.json` configuration, and ssdev does not modify the module's Composer
files. Within the container, refer to module files through `/workspace/module`.

## Optional development app

A development app can provide demo page types, DataObjects, extensions, mock
services, Silverstripe configuration, and templates without adding them to the
module's normal runtime. For example, use this repository layout:

```text
development/
├── _manifest_exclude
└── app/
  ├── _config/
  │   └── development.yml
  ├── src/
  │   └── DemoPage.php
  └── templates/
```

**The development app directory must contain either an `_config/` directory or
an `_config.php` file.** For this example, place it in `development/app/`;
without one of these markers, Silverstripe will not discover the app or its
classes. The app does not need its own `composer.json`.

Create an empty `development/_manifest_exclude` file **in the parent**, not in
`development/app`. This prevents Silverstripe's manifest scanner from discovering
the development app inside the installed module, while the separate top-level
link allows it to discover the app. Keep the development classes outside all
normal module Composer `autoload` mappings as well: `_manifest_exclude` does not
disable Composer autoloading.

Set the path in `package.json`:

```json
{
  "ssdev": {
    "mode": "module",
    "module-app": "development/app"
  }
}
```

The path may use another directory name, but must be a non-empty relative path
to an existing **strict subdirectory** of the module repository. The repository
root itself, including paths or symlinks resolving to it, is not allowed.
ssdev validates it inside the host container, including any symlinks. Absolute
paths and symlinks escaping the mounted repository are rejected.

After initialization, ssdev links `/var/www/html/dev-app` to the selected directory
under `/workspace/module`. There is no extra bind mount and the recipe's `app/`
is left intact. `ssdev up`, `ssdev serve`, and `ssdev run` synchronize the link,
including when the instance already exists. Changing or removing `module-app`
updates or removes only ssdev's managed link, without a Composer update or volume
reset. An unrelated file, directory, or symlink at `dev-app` is never replaced;
remove or rename the conflict yourself before enabling the option. `ssdev exec`
can access the link in the running container after synchronization.

After adding, changing, or removing the app or its files, perform the usual
Silverstripe maintenance in the browser, for example `/dev/build?flush=1`.
ssdev does not build the database or flush manifests automatically.

The layout is independent of ssdev. In a conventional Silverstripe installation,
link or mount the same `development/app` directory as a separate top-level project
directory, and retain the parent `_manifest_exclude` in the installed module. You
may optionally add `/development export-ignore` to `.gitattributes` to omit these
files from Git distribution archives.


## Dependencies

Regular module dependencies belong in the module's `require` section. Composer
resolves them through the installed module. A module development dependency
must be declared in **both** the module `composer.json` under `require-dev` and
the module `package.json` under `ssdev.module-deps`, with consistent version
constraints. The latter installs it as `require-dev` in the generated
Silverstripe application. For example, PHPStan can be added there:

```json
{
    "ssdev": {
        "mode": "module",
        "module-deps": {
            "phpstan/phpstan": "^2"
        }
    }
}
```

An entry in `module-deps` must not duplicate a package in the generated root
`require` section, including the local module itself when it is a runtime
requirement. ssdev reports the conflicting package before running Composer.
Packages already in the recipe's `require-dev` may still be specified, and their
constraints are combined.

The generated project starts from a saved copy of the recipe's original Composer
configuration. Each `ssdev update-module-deps` regenerates its root configuration
from that base, the current module package name, and the current `module-deps`.
This applies additions, removals, and constraint changes, as well as changes to
regular module requirements, autoloading, and resource exposure. Recipe dependencies,
scripts, repositories, plugin permissions, and other configuration are preserved.

If the base recipe directly requires the local module, ssdev preserves that
requirement and lets Composer infer the local package version from its checkout
or Composer metadata. The checkout must satisfy the recipe's version and stability constraints;
for example, a development branch may not satisfy a requirement marked `@stable`.
Composer reports incompatible constraints rather than replacing the local module
with a remote package. A local module not directly required by the base recipe
is assigned the synthetic `dev-ssdev` version.

This version can conflict with a constraint imposed by a transitive dependency
of the recipe or another installed package, even if the checkout itself would
otherwise be compatible. In that case Composer may fail to resolve the local
module. This is particularly relevant when developing Silverstripe core modules.
ssdev does not automatically infer a version for transitively required modules.

The managed application does not automatically inherit the module's `require-dev`,
`autoload-dev`, Composer scripts, repositories, or other root-only Composer
configuration. After changing either declaration, update **both** lists with
consistent constraints. Run `ssdev update-module-deps` to synchronize
`ssdev.module-deps` into the managed application; Composer reads the module's
`composer.json` requirements itself. The update command performs a full Composer
update, so other packages may also move within their permitted version
constraints. Normal startup does not run Composer install or update.

## Workflow

```bash
# Start the development environment
ssdev up

# Run a development tool
ssdev run -- vendor/bin/phpstan analyse /workspace/module/src

# Update dependencies from the host
ssdev update-module-deps

# Stop the environment
ssdev down

# Completely reset the environment
ssdev down -v
ssdev up
```

`up`, `serve`, and `run` ensure the instance has been initialized before using
it. Fresh initialization uses a temporary named Composer target inside the
managed volume and moves all project files, including dotfiles, into place while
preserving the shared provisioning lock. ssdev creates a completion marker only
after Composer dependency installation and resource exposure succeed. Later starts reuse the instance without reinstalling
dependencies. They also repair resource links created at the wrong path by older
versions of ssdev. If the correct resource path contains an unrelated file or link,
ssdev reports a conflict rather than replacing it. `exec` still requires a running
host container. `print`, `pull`, `build`, and `down` do not initialize the instance.

The generated Silverstripe instance, database, and stored assets persist in Docker
volumes. `ssdev down` preserves them. `ssdev down -v` removes both the managed
instance and database volumes, including stored assets. Changing `recipe` does not
recreate an existing instance; use `ssdev down -v` before starting again to use a
different recipe.

Run Silverstripe maintenance through the browser after the environment is up,
for example `/dev/build` or `?flush=1`. ssdev does not run database builds or
cache flushing automatically.

## Dependencies for local IDEs and coding agents

The managed application's dependencies live in a Docker volume, so editors such
as VS Code with Intelephense cannot resolve framework classes like
`SilverStripe\ORM\DataObject` from the module checkout alone. Coding agents
started with `ssdev agent <name>` in module mode also receive the managed
instance at `/var/www/html` and can run `ssdev-update-module-deps` inside their
container to update it without host Docker access. Module-mode agents live-mount
the host `php/` container utility tree read-only over the baked `/opt/ssdev/php`
tree; project-mode agents use the baked tree. The public container commands are
`/usr/local/bin/ssdev` and `/usr/local/bin/ssdev-update-module-deps`, both
symlinked to entry points under `/opt/ssdev/php/bin`. Agent preparation clears the
managed root's sticky bit so the non-root agent can replace Composer metadata;
only managed Composer metadata, `vendor/` paths, and the configured Silverstripe
resources directory are changed, without following resource symlinks or changing
unrelated assets. The container command reads the current module `package.json` on every
update, honors explicit CLI overrides, and preserves a managed development-app
link when a module has no `package.json` and no explicit `module-app` override.
Host-side provisioning follows the same rule.
It requires an initialized instance and uses the same provisioning lock and
post-update permission preparation as host provisioning. For local IDE
development, run a second Composer install in the module repository from the
module checkout:

```sh
ssdev up
ssdev exec -- composer --working-dir=/workspace/module install
```

Composer runs inside the container and writes the module's dependencies to the
checkout's `vendor/` directory through the existing mount. Developers can then
use Go to Definition in their local editor, and agents can read the package
sources from the same workspace.

This installation follows the module's own `composer.json`. The managed application 
resolves its dependencies separately with the configured recipe and `ssdev.module-deps`, 
so the installed packages and versions can differ.

## Running tools and accessing files

Commands run by `ssdev run` and `ssdev exec` use `/var/www/html` as their default
working directory. The application dependencies are available there under
`vendor/`; module source is under `/workspace/module`. For example:

```
ssdev run -- vendor/bin/phpunit /workspace/module/tests
ssdev run -- sh -lc 'cd /workspace/module && git status --short'
```

Tool packages must be listed under `module-deps`. After changing that list or the
module's Composer dependencies, run `ssdev update-module-deps` before using the
new dependency set.

## Limitations

- Module mode supports one local module per ssdev environment.
- The selected host image must support the configured recipe, Composer, the
  `/var/www/html/public` document root, and symlinks.
- Do not override `module_data` at `/var/www/html` or add mounts beneath it;
  preserve the separate module source mount at `/workspace/module`.
- A transitive dependency may require a local module version incompatible with
  the synthetic `dev-ssdev` version, particularly for Silverstripe core modules.
- Updating dependencies can update any package within its allowed constraints.
- The module's development-only Composer settings are not imported into the
  generated project.
- Git worktrees are isolated by ssdev, but their `.git` metadata is not mounted
  into coding agents; use a regular checkout for Git commands inside an agent.

The module itself remains independent of ssdev and its repository structure does
not need to change when developers use another environment.
