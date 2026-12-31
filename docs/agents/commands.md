# Commands

| Command | Implementation | Important behavior |
| --- | --- | --- |
| `up`, `serve` | `commands/serve.js` | Locks startup, ensures module provisioning, starts `host`, and prints the web URL. |
| `down` | `commands/down.js` | Allows stopped-instance discovery; `-v`/`--volumes` removes volumes. |
| `run` | `commands/run.js`, `commands/executeCommand.js` | Ensures provisioning and runs with `--rm` in a fresh container. |
| `exec` | `commands/exec.js`, `commands/executeCommand.js` | Requires a running instance and executes in that container. |
| `agent <name> [args..]` | `commands/agent.js`, `docker/getRootComposeFile/agentService.js` | Adds an `agent` Compose service depending on `host`, ensures module provisioning, and forwards agent arguments/status. |
| `url` | `commands/url.js` | Requires a running instance and prints the selected web URL. |
| `ports` | `commands/ports.js` | Requires a running instance and prints host/database bindings. |
| `status` | `commands/status.js`, `docker/readiness.js` | Discovers running or stopped instances and reports lifecycle/readiness without mutation; supports `--json`. |
| `wait` | `commands/wait.js`, `docker/readiness.js` | Polls the same readiness evaluation with bounded checks; default timeout is 120 seconds, zero performs one inspection, and failed required services exit promptly with their names. |
| `print` | `commands/print.js` | Prints the generated default Compose YAML without starting anything. |
| `pull`, `build` | `commands/pull.js`, `commands/build.js` | Pull or build all configured services. |
| `init` | `commands/init.js` | Runs Composer `create-project` in the selected container. |
| `update-module-deps` | `commands/updateModuleDeps.js` | Host-side no-op in project mode; requests an `update` provisioning action in module mode. |
| `ssdev-update-module-deps` (inside module agents) | `php/src/ModuleDependencyUpdater.php`, `php/bin/module-dependency-updater.php` | Updates the mounted Silverstripe instance without host Docker access; refuses outside module-mode agents and rejects arguments. Baked at `/opt/ssdev/php` and symlinked from `/usr/local/bin/ssdev-update-module-deps`; module-mode agents live-mount the host `php/` tree over it. |
| `ssdev` (inside agent containers) | `php/src/ContainerProxy.php`, `php/bin/container-proxy.php` | PHP proxy validates the environment, prints URL/help, rejects unsupported commands, delegates `update-module-deps`, and replaces itself with local `run`/`exec` commands via `pcntl_exec` without Docker access. Baked at `/opt/ssdev/php` and symlinked from `/usr/local/bin/ssdev`; module-mode agents live-mount the host `php/` tree over it. |

The host-side `run` and `exec` pass commands after `--` to Docker Compose. `cli.js` forwards their exit codes and signals without adding an ssdev error message for the child command. Provisioning or instance-discovery failures are reported by ssdev before the child command starts. Inside agent containers, the separate `ssdev` PHP proxy changes to the effective application directory and uses `pcntl_exec` for local execution and updater delegation, preserving the controlling terminal and native statuses without Docker Compose.

The user-facing command overview is in [docs/developer/README.md](../developer/README.md).
