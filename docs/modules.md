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
