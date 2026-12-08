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
image is configured by ssdev; a project can select another with `image-host`.

## Instance and source layout

The current working directory is mounted at `/workspace/module`. The generated
Silverstripe project is stored in the persistent `module_data` Docker volume and
mounted at `/var/www/html`; this is the host service's working directory. The
database remains in its separate `db_data` volume. Composer installs the module
from `/workspace/module` using a path repository with symlinks, so PHP source,
configuration, templates, and other module files remain directly editable in the
repository. Composer's autoloader and Silverstripe's module discovery use that
installed package link. The Vendor Plugin exposes the module's frontend resources
using symlinks.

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
to an existing directory whose resolved location is inside the module repository.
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

### Manual verification

Use a disposable module checkout and database. Create the layout above, with a
demo page class, a YAML setting in `_config/development.yml`, and a distinctive
template. Set `module-app`, run `ssdev up`, and visit `/dev/build?flush=1`.
Check the page class, setting, and template in the browser; edit each source file
and flush again to confirm live changes. Check that the original module files and
its Composer files have not changed.

Add a recognizable database record, then change `module-app` to another valid
directory, run `ssdev up`, and flush/build again. Remove the option and repeat;
verify the link and development-only behavior disappear, while the database
record, generated instance, recipe `app/`, and assets remain. To check isolation,
install the module in a separate conventional Silverstripe project without the
top-level development-app link and flush: the development classes, YAML setting,
and template should not be discovered. With the link present, verify each is
discovered once rather than through both the installed module and `dev-app`.

## Dependencies

Regular module dependencies belong in the module's `require` section. Composer
resolves them through the installed module. `ssdev.module-deps` is for tools or
other environment-only packages that should be installed as `require-dev` in the
generated Silverstripe instance. For example, PHPStan can be added there:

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

The generated project starts from a saved copy of the recipe's original Composer
configuration. Each `ssdev update-module-deps` regenerates its root configuration
from that base, the current module package name, and the current `module-deps`.
This applies additions, removals, and constraint changes, as well as changes to
regular module requirements, autoloading, and resource exposure. Recipe dependencies,
scripts, repositories, plugin permissions, and other configuration are preserved.

The module's own `require-dev`, `autoload-dev`, Composer scripts, repositories,
and other root-only Composer configuration are not inherited. Use
`ssdev.module-deps` for development tools. The update command performs a full
Composer update, so other packages may also move within their permitted version
constraints. Normal startup does not run Composer install or update.

## Workflow

```bash
# Start the development environment
ssdev up

# Run a development tool
ssdev run -- vendor/bin/phpstan analyse /workspace/module/src

# Update dependencies
ssdev update-module-deps

# Stop the environment
ssdev down

# Completely reset the environment
ssdev down -v
ssdev up
```

`up`, `serve`, and `run` ensure the instance has been initialized before using
it. ssdev creates a completion marker only after Composer dependency installation
and resource exposure succeed. Later starts reuse the instance without reinstalling
dependencies. `exec` still requires a running host container. `print`, `pull`,
`build`, and `down` do not initialize the instance.

The generated Silverstripe instance, database, and stored assets persist in Docker
volumes. `ssdev down` preserves them. `ssdev down -v` removes both the managed
instance and database volumes, including stored assets. Changing `recipe` does not
recreate an existing instance; use `ssdev down -v` before starting again to use a
different recipe.

Run Silverstripe maintenance through the browser after the environment is up,
for example `/dev/build` or `?flush=1`. ssdev does not run database builds or
cache flushing automatically.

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
- A custom Compose override can change mounts or working directories; preserve the
  module source and `module_data` mounts for module mode.
- Updating dependencies can update any package within its allowed constraints.
- The module's development-only Composer settings are not imported into the
  generated project.

The module itself remains independent of ssdev and its repository structure does
not need to change when developers use another environment.
