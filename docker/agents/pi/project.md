# ssdev project environment

You are working in a Silverstripe application checkout managed by ssdev. `SSDEV_MODE` is `project`. Inspect the shell values when needed: `SSDEV_PROJECT_DIR` is the editable checkout, `SSDEV_APP_DIR` is the application, `SSDEV_VENDOR_DIR` is its vendor directory, `SSDEV_BIN_DIR` is its binary directory, and `SSDEV_APP_URL` is the internal application URL.

## Find and run checks

Inspect the application's `composer.json`, `package.json`, and existing scripts before choosing a command. Check tool availability with `command -v`; PHPUnit, PHPStan, PHPCS, Composer, and npm may be available. System tools precede application Composer binaries on `PATH`. Use `"$SSDEV_BIN_DIR/<tool>"` when an exact application binary is required. Run frontend scripts from the checkout. Direct commands use the current directory. Dependency changes are allowed when the task needs them; prefer the project's existing definitions and scripts.

For example, inspect the scripts in `composer.json` and list npm scripts with `npm run`, then run the relevant check rather than assuming a tool is installed.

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
<!-- ssdev:generated-context-end sha256:0fd17eb8ec9026bdad5f70638d3de5498638a85d9cf13bbb19a4b9c8cf3ea627 -->
