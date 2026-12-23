# Coding agent images

Agent containers live in `docker/agents/` and are published by
`.github/workflows/docker-agents.yml`.

## Images

| Image | Contents |
| --- | --- |
| `syntrocontainer/ssdev-agent-base` | Shared tooling and `agent` user. |
| `syntrocontainer/ssdev-agent-pi` | Base plus Pi (`@earendil-works/pi-coding-agent`). |
| `syntrocontainer/ssdev-agent-copilot` | Base plus GitHub Copilot CLI (`@github/copilot`). |
| `syntrocontainer/ssdev-agent-opencode` | Base plus OpenCode (`@opencode/cli`). |

All images run as the non-root user `agent` (UID/GID 1000) with `HOME=/home/agent`
and work in `/workspace`. Agent images default to starting their agent via `CMD`.

## Shared dependencies

Base image: `node:24-trixie-slim` (Node 24, npm) with Debian Trixie packages:

- PHP 8.4 CLI with `mbstring`, `xml`, `curl`, `zip`, `intl`, `gd`, `mysql`,
  `bcmath`, `sqlite3`, and `soap`; Composer copied from `composer:2`.
- Python 3, pip, venv, and `python` symlink.
- `uv` and `uvx` (`uv@0.14.0`) in `/usr/local/bin`.
- Playwright CLI (`playwright@1.66.1`) with Chromium and system dependencies in
  `/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`). `xvfb` is included for headed runs.
- `gh` (`gh@2.108.0`) in `/usr/local/bin`.
- The PHP module provisioner and container-internal `ssdev-update-module-deps`
  command in module-mode agent containers.
- `git`, `ripgrep`, `jq`, `make`, `curl`, `wget`, `openssh-client`, `unzip`, `zip`,
  `procps`, and runtime libraries for native agent binaries.

## Agent specifics

- Pi requires Node >= 22.19 and is installed with `--ignore-scripts`; the
  version is the `PI_VERSION` build arg. `PI_SKIP_VERSION_CHECK=1` avoids
  network startup checks.
- Copilot CLI installs the native binary through npm optional dependencies; the
  version is `COPILOT_VERSION`. `COPILOT_AUTO_UPDATE=false` keeps the pinned
  version. Authenticate with `GH_TOKEN`/`GITHUB_TOKEN` or `copilot /login`.
- OpenCode installs the native binary through `@opencode/cli`'s postinstall; the
  version is `OPENCODE_VERSION`.

Credentials should be passed at runtime (environment variables or a mounted
config volume) and never baked into images. `ssdev agent <name>` runs these
images through a dedicated Compose service; see [usage](../developer/coding-agents.md#run-with-ssdev).

## Local build

```sh
# The repository root is the build context because the base image copies
# commands/moduleProvisioning.php and the container-internal dependency updater.
docker build -f docker/agents/base.Dockerfile -t syntrocontainer/ssdev-agent-base:latest .
docker build -f docker/agents/pi.Dockerfile -t syntrocontainer/ssdev-agent-pi:latest .
docker build -f docker/agents/copilot.Dockerfile -t syntrocontainer/ssdev-agent-copilot:latest .
docker build -f docker/agents/opencode.Dockerfile -t syntrocontainer/ssdev-agent-opencode:latest .
```

## Runtime-aware consumption and future publishing

ssdev resolves agent images as `<repository>:<agent-version>`, with an unset
agent version inheriting the effective `host-version`. Thus the default rolling
tag is `<host-version>` (for example `8.4-apache`), and an explicit version uses
`<agent-version>` verbatim (for example `1.10.0-8.4-apache`). The future
version-specific publishing convention is `<agent-version>-<host-version>`;
the agent name is not included in either tag. See
[Configuration](../developer/configuration.md#image-resolution) for validation,
custom repositories, and legacy host migration.

**The new default agent tags are not yet published.** They will become available
after the separate container publishing changes are implemented; ssdev does not
query Docker Hub or infer runtimes from image metadata. The PHP runtime matrix
is maintained in the [internal container build workflow](https://github.com/syntro-opensource/workflows/blob/master/.github/workflows/internal_build_containers.yml)
and is not duplicated as an ssdev allowlist.

## Publishing

The workflow builds `linux/amd64` and `linux/arm64` images, pushes the base
image first, then builds each agent image with `BASE_IMAGE` pointing at the
published base. Agent images are tagged `latest`, `sha-<commit>`, and the
version read from the `*_VERSION` build arg in their Dockerfile (for example
`1.11.0` for Pi). Docker Hub login uses the
`DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` secrets. It runs on pushes to
`master` (and temporarily `add-coding-agents`) affecting the agent Dockerfiles,
on manual dispatch, and weekly to pick up base OS security updates.
