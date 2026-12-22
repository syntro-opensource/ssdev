# Coding agent containers

ssdev publishes isolated containers for coding agents. Each image includes PHP 8.4
and Composer, Node.js 24 and npm, Python 3, `uv`/`uvx`, `make`, Playwright with
Chromium, `jq`, `git`, `gh`, `ripgrep`, and the agent CLI. Images run as the non-root user `agent`
(UID/GID 1000) and work in `/workspace`.

| Agent | Image | Default command |
| --- | --- | --- |
| Pi | `syntrocontainer/ssdev-agent-pi:latest` | `pi` |
| GitHub Copilot CLI | `syntrocontainer/ssdev-agent-copilot:latest` | `copilot` |
| OpenCode | `syntrocontainer/ssdev-agent-opencode:latest` | `opencode` |

## Run with ssdev

```sh
# Interactive agent in its own Compose service
ssdev agent pi
ssdev agent copilot
ssdev agent opencode

# Unattended execution: arguments are passed to the agent CLI
ssdev agent copilot -- --prompt "Implement the requested feature"
ssdev agent pi -- --print "Explain this module"
ssdev agent opencode -- run "Explain this module"
```

Without arguments, the image's default interactive command is used. Arguments
can also be given directly after the agent name. The agent is added to the
Compose stack and started with `docker compose run --rm`; its `host` dependency
starts the web and database services on the same Compose network, so Playwright
can reach the host. In project mode the repository is mounted at `/var/www/html`,
which is also the agent's working directory. In module mode the checkout is
mounted at `/workspace/module`, which is the working directory; the generated
Silverstripe instance is mounted from the `module_data` volume at `/var/www/html`.
Module mode runs the existing `ensure` provisioning before starting the agent.

Inside a module-mode agent, run `ssdev-update-module-deps` to synchronize the
mounted Silverstripe installation with the module's `ssdev.module-deps` settings.
It uses the same PHP provisioner as the host command and needs neither host
Docker access nor a Docker socket. The command refuses to run in project mode.
The host-side `ssdev update-module-deps` command remains available separately.
Credentials can be supplied through a Compose override for the `agent` service;
do not bake them into an image.

## Direct Docker usage

Mount the project into `/workspace` and pass credentials through the environment:

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -e ANTHROPIC_API_KEY \
  syntrocontainer/ssdev-agent-pi:latest
```

For Copilot CLI, pass a token with the Copilot Requests permission through
`GH_TOKEN` (or `GITHUB_TOKEN`):

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -e GH_TOKEN \
  syntrocontainer/ssdev-agent-copilot:latest
```

For OpenCode, pass your provider API key or mount an OpenCode configuration.
Override the default command with `bash` to use the tooling directly:

```sh
docker run --rm -it -v "$PWD:/workspace" syntrocontainer/ssdev-agent-opencode:latest bash
```

Playwright browsers are stored in `/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`).
Run `playwright` directly, for example `playwright screenshot --browser chromium <url> <file>`.
`xvfb` is available for headed browser runs.
