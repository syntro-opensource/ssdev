# ssdev documentation

ssdev manages a Docker-based development environment for Silverstripe applications and standalone modules.

## Quick start

Install [Node.js](https://nodejs.org/) and Docker, then install ssdev globally:

```sh
npm install -g ssdev
```

From a Silverstripe project root, start and inspect the environment:

```sh
ssdev up
ssdev url
ssdev down
```

Use `npx ssdev --help` to try ssdev without a global installation. For a standalone module, see [Module development](modules.md).

## Commands

| Command | Purpose |
| --- | --- |
| `ssdev up` / `ssdev serve` | Start the environment. |
| `ssdev url` | Print the running web URL. |
| `ssdev ports` | Show published host and database ports. |
| `ssdev status` / `ssdev status --json` | Inspect lifecycle and readiness without changing the environment. |
| `ssdev wait [--timeout <seconds>]` | Wait until the environment is ready. |
| `ssdev down` | Stop the environment; `-v` also removes volumes. |
| `ssdev run -- <command>` | Run a command in a fresh container. |
| `ssdev exec -- <command>` | Run a command in the running host container. |
| `ssdev agent <pi\|copilot\|opencode> [-- <args>]` | Run a coding agent interactively or unattended. |
| `ssdev build` / `ssdev pull` | Build or pull container images. |
| `ssdev print` | Print the generated Compose configuration. |
| `ssdev init <path>` | Create a Silverstripe project with Composer. |
| `ssdev update-module-deps` | Synchronize module-mode Composer dependencies from the host. |

Inside coding-agent containers, `run`, `exec`, `update-module-deps`, and `url`
have a smaller container-local meaning. The shared agent images provide a
separate `ssdev` proxy that executes in the current container without Docker
access; see [Coding agent containers](coding-agents.md#container-internal-ssdev-proxy).
The host-side commands above remain unchanged.

## Topics

- [Configuration](configuration.md): options and `package.json` settings.
- [Host container](hostcontainer.md): custom images and Compose overrides.
- [Custom services](services.md): additional Docker services.
- [Environment status and readiness](environment-status.md): JSON status, health checks, and scripted waits.
- [Composer dependencies](composer.md): dependency management.
- [Module development](modules.md): module mode, development apps, and workflows.
- [Executing tests](testing.md): PHPUnit, PHPStan, and other tools.
- [Agent mode and parallel worktrees](agent-mode.md): isolated environments.
- [Coding agent containers](coding-agents.md): isolated Pi, Copilot, and OpenCode images.
- [PHP-only container utilities (ADR)](../adr/0001-php-only-container-utilities.md): container utility layout and delivery model.
- [Operating system prerequisites](os/): macOS, Linux, and Windows notes.
