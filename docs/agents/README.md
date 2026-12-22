# Agent documentation

Dense implementation notes for coding agents working on ssdev. User-facing documentation lives in [docs/developer](../developer/README.md).

## Topics

- [Architecture](architecture.md): CLI, Compose generation, instance discovery, and provisioning flow.
- [Commands](commands.md): command handlers and their lifecycle behavior.
- [Configuration](configuration.md): CLI/package configuration and Compose merging.
- [Module mode](module-mode.md): provisioning, mounts, volumes, and dependency updates.
- [Testing](testing.md): test commands and test organization.
- [Coding agent images](coding-agent-images.md): Dockerfiles, dependencies, and Docker Hub publishing for Pi, Copilot, and OpenCode containers.

Keep user-facing behavior in `docs/developer/`; use these files for implementation details and continuation context.
