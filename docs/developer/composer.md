# Installing Composer Dependencies

> **Note**: if you use a different container than the default, these docs only
> apply if you have composer built-in

ssdev uses docker and by default hosts Silverstripe inside a container that comes
bundled with a composer binary.

This makes managing dependencies an easy task as you can rely on the platform
inside the container, which contains the default requirements of a Silverstripe
installation. You can also customize the used container in order to mirror
your production environment.

ssdev gives you the option to execute commands in your host container, which in
turn allows you to execute composer directly:

```
ssdev exec -- composer require syntro/silvershare
```

You can use composer as if it were natively on your system.

## Module mode

In module mode, Composer commands run from the generated Silverstripe instance
at `/var/www/html`, not from the module repository. Regular dependencies declared
in the module's `require` are resolved when the module is installed through its
local Composer path repository. Changes to regular module dependencies, autoloading,
or exposed resources are applied with:

```
ssdev update-module-deps
```

A module-mode coding agent can instead run `ssdev-update-module-deps` inside its
own container. That command updates the mounted `/var/www/html` instance using
the mounted `/workspace/module` checkout, without access to the host Docker
socket. It is unavailable in project mode.

Additional environment-only tools and compatibility dependencies belong in
`ssdev.module-deps` in the module repository's `package.json`. Declare each
module development dependency in both that list and the module `composer.json`
under `require-dev`, with consistent constraints, and update both after changes.
`update-module-deps` synchronizes `ssdev.module-deps` as `require-dev`
configuration in the managed instance and performs a full `composer update`; it
may update other packages within their allowed constraints. Composer reads the
module's `composer.json` requirements itself. Normal startup does not update
dependencies.

The module's `autoload-dev`, root `scripts`, and other root-only Composer
settings are not copied into the generated instance. See
[module development](modules.md#dependencies) for configuration, restrictions
on runtime requirement overlaps, and local package version limitations.
