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
