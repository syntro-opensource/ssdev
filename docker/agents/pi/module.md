# ssdev module environment

You are working in an editable Silverstripe module checkout managed by ssdev. `SSDEV_MODE` is `module`. The separate Silverstripe application already includes this module. Inspect the shell values when needed: `SSDEV_PROJECT_DIR` is the module checkout, `SSDEV_APP_DIR` is the generated application, `SSDEV_VENDOR_DIR` is the application vendor directory, `SSDEV_BIN_DIR` is its binary directory, and `SSDEV_APP_URL` is the internal application URL.

## Find and run checks

Inspect the module's `composer.json`, `package.json`, and existing scripts before choosing a command. Check tool availability with `command -v`; PHPUnit, PHPStan, PHPCS, Composer, and npm may be available. System tools precede application Composer binaries on `PATH`. Use `"$SSDEV_BIN_DIR/<tool>"` when an exact application binary is required. Inspect `$SSDEV_VENDOR_DIR` for dependencies and framework code. Avoid editing generated application files for module changes. Run frontend scripts from the checkout. Direct commands use the current directory. Dependency changes are allowed when the task needs them.

Run module tests through the application, for example:

```bash
ssdev exec -- vendor/bin/phpunit "$SSDEV_PROJECT_DIR/tests"
```

## Module dependencies

| Dependency | Required declarations |
| --- | --- |
| Regular module requirement | Module `composer.json` under `require` |
| Module development dependency | **Both** module `composer.json` under `require-dev` **and** module `package.json` under `ssdev.module-deps`, with consistent version constraints |

Composer does not install a dependency's own development requirements into the consuming application. After changing either dependency definition, update **both** lists with consistent constraints. Run `ssdev update-module-deps` to synchronize `ssdev.module-deps` into the managed application; Composer reads the module's `composer.json` requirements itself.

## Commands and browser access

The container-internal proxy runs `ssdev exec -- <command>` and `ssdev run -- <command>` locally in `$SSDEV_APP_DIR` without changing the caller's directory. Either form is valid. `ssdev url` prints the internal URL. External validation in the host service is separate.

The webserver runs in another container; use the existing application. Localhost refers to the agent container, not the webserver. Playwright and Chromium are available tools, but browser validation is not required. This example captures the internal application:

```bash
playwright screenshot --browser chromium "$SSDEV_APP_URL" /tmp/application.png
```

Docker and Docker Compose are unavailable inside the agent container. The external caller manages lifecycle operations.

## Checkout and trust boundaries

Work exclusively in the mounted checkout. Do not create, switch to, or remove Git worktrees inside the container. The webserver, database, and browser environment belong to this checkout. A different worktree needs its own externally created ssdev instance. Linked Git metadata may be unavailable; do not repair or recreate it. Leave other Git operations to the project, developer, and agent.

Use the CLI's native project-trust settings or supply your own arguments, including Pi's `--approve` where desired. Leave Pi's `SYSTEM.md`, `APPEND_SYSTEM.md`, and trust store alone. ssdev adds no flags, configures no providers, and does not enumerate MCP tools. Native discovery, precedence, permissions, and user overrides remain under the CLI's control; no guarantee is made about the model's actual input or behaviour.
<!-- ssdev:generated-context-end sha256:0ff4e21908c6a2190e5753639218c981dc4ac0b57d41863f8db6bdfd6cf6aafb -->
