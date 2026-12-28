# ssdev - A Simple yet Powerful Silverstripe Development Environment Manager 🚀

[![npm](https://img.shields.io/npm/v/ssdev)](https://www.npmjs.com/package/ssdev)
[![npm](https://img.shields.io/npm/dt/ssdev)](https://www.npmjs.com/package/ssdev)
![NPM](https://img.shields.io/npm/l/ssdev)
[![Tests](https://github.com/syntro-opensource/ssdev/workflows/Tests/badge.svg)](https://github.com/syntro-opensource/ssdev/actions?query=workflow%3ATests)

ssdev provides a Docker-based development environment for Silverstripe applications and standalone modules.

## Features

- Project and module modes for applications and standalone modules.
- Custom host/database images, Compose services, and Composer dependencies.
- Agent mode for isolated parallel worktrees with dynamic ports.
- Read-only environment inspection with `ssdev status [--json]` and bounded readiness waits with `ssdev wait`.
- Isolated Docker images for Pi, GitHub Copilot CLI, and OpenCode coding agents, inheriting the host PHP runtime by default and runnable interactively or unattended with `ssdev agent <name>`.
- Reusable `~/.ssdev` native agent configuration with read-only host sources and isolated, ephemeral container copies.
- Mode-specific static instructions for Pi, GitHub Copilot CLI, and OpenCode, delivered through their native user-level files.
- A container-internal `ssdev` proxy for local command execution, module dependency updates, and internal URL discovery without Docker access.
- Commands for startup, inspection, execution, builds, and cleanup.

## Prerequisites

ssdev requires Node.js ^20.19.0, ^22.12.0, or >=23 and Docker. See the OS-specific notes:

- [macOS](docs/developer/os/mac.md)
- [Windows](docs/developer/os/windows.md)
- [Linux](docs/developer/os/linux.md)

## Quick setup

Try ssdev without installing it:

```sh
npx ssdev --help
```

For regular development, install it globally:

```sh
npm install -g ssdev
```

From a Silverstripe project root:

```sh
ssdev up
ssdev status
ssdev wait
ssdev url
ssdev down
```

For a standalone module, add this to its `package.json`:

```json
{
  "ssdev": {
    "mode": "module"
  }
}
```

Then follow the [module development guide](docs/developer/modules.md).

## Documentation

- [Getting started and command overview](docs/developer/README.md)
- [Configuration](docs/developer/configuration.md)
- [Host container](docs/developer/hostcontainer.md)
- [Custom services](docs/developer/services.md)
- [Environment status and readiness](docs/developer/environment-status.md)
- [Composer dependencies](docs/developer/composer.md)
- [Module development](docs/developer/modules.md)
- [Executing tests](docs/developer/testing.md)
- [Agent mode and parallel worktrees](docs/developer/agent-mode.md)
- [Coding agent containers](docs/developer/coding-agents.md)

For a new Silverstripe project, see [`syntro/ssto`](https://github.com/syntro-opensource/silverstripe-ssto).

## More info

- [Changelog](CHANGELOG.md)
- [Contributing guide](CONTRIBUTING.md)
- [License](LICENSE)
