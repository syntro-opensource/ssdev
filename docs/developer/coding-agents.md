# Coding agent containers

ssdev provides isolated containers for coding agents. Agent images inherit PHP,
extensions, configuration, and Composer from the corresponding Silverstripe
host image. They also include Node.js 24 and npm, Python 3, `uv`/`uvx`, `make`,
Playwright with Chromium, `jq`, `git`, `gh`, `ripgrep`, and the agent CLI. Images
run as the non-root user `agent` (UID/GID 1000) and work in `/workspace`.

| Agent | Image repository | Default command |
| --- | --- | --- |
| Pi | `ghcr.io/syntro-opensource/ssdev-agent-pi` | `pi` |
| GitHub Copilot CLI | `ghcr.io/syntro-opensource/ssdev-agent-copilot` | `copilot` |
| OpenCode | `ghcr.io/syntro-opensource/ssdev-agent-opencode` | `opencode` |

By default, the agent tag is the effective `host-version` (initially `8.4-apache`),
so the agent and Silverstripe host use the same PHP runtime. Use the independent
`pi-image`/`pi-version`, `copilot-image`/`copilot-version`, and
`opencode-image`/`opencode-version` options to select other repositories or
explicit tags. Image options are repositories without tags; version options are
complete Docker tags. Explicit versions are used verbatim and are not rewritten
when the host version changes.

```sh
# Inherit the host runtime tag
ssdev --host-version 8.3-apache agent pi

# Select an explicit Pi tag without changing the host
ssdev --host-version 8.4-apache --pi-version 1.10.0-8.4-apache agent pi
```

The unified container workflow publishes all five ssdev-owned images to GHCR,
including a rolling `<host-version>` tag and a version-specific
`<agent-version>-<host-version>` tag for each agent. The agent name is not part
of the tag. Availability depends on a successful publishing run and the GHCR
packages being set to **Public** for anonymous pulls. See
[Configuration](configuration.md#image-resolution)
for compatibility and custom image examples, [`docker/php-versions.json`](../../docker/php-versions.json)
for the authoritative build matrix, and [the container image guide](../agents/coding-agent-images.md)
for publishing and local builds. The upstream
[PHP runtime matrix](https://github.com/syntro-opensource/workflows/blob/master/.github/workflows/internal_build_containers.yml)
is a reference, not an ssdev validation allowlist.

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
can also be given directly after the agent name. Put global ssdev options,
including the image and version options, before `agent`; after the agent name,
only `--tty` and `--no-tty` are ssdev controls and all other arguments are
forwarded to the agent. Arguments after `--` are always forwarded unchanged. The
agent is added to the Compose stack and started with `docker compose run --rm`; its `host` dependency
starts the web and database services on the same Compose network, so Playwright
can reach the host. In project mode the repository is mounted at `/var/www/html`,
which is also the agent's working directory. In module mode the checkout is
mounted at `/workspace/module`, which is the working directory; the generated
Silverstripe instance is mounted from the `module_data` volume at `/var/www/html`.
Module mode runs the existing `ensure` provisioning before starting the agent.
Fresh initialization asks Composer to create a named project in a temporary
child of the managed volume, then moves all files, including dotfiles, into
place while preserving the active provisioning lock. Agent permission
preparation clears the managed root's sticky bit so the non-root agent can
replace Composer metadata; unrelated assets are not recursively changed.
An existing ssdev instance for the real working-directory path is reused with
its current project/module mode. Otherwise the agent starts an isolated
agent-mode Compose project; paths are resolved before deriving its name, so
parallel checkouts with the same directory name do not share projects or volumes.
Instances owned by another directory are never adopted. Explicit mode labels
take precedence; older instances without labels use the previous Compose
project-name detection, including when only the ownership label is missing.

Interactive use allocates a TTY when stdin is a terminal. Use `--tty` to request
one explicitly or `--no-tty` to disable it; native agent arguments do not force
TTY support off. Arguments after `--` are forwarded unchanged, provisioning does
not consume their piped input, and the agent's exit code and signals are
propagated.

Inside a module-mode agent, run `ssdev-update-module-deps` to synchronize the
mounted Silverstripe installation with the module's current `ssdev.module-deps`
settings. The updater re-reads `package.json` on every invocation, preserves
explicit CLI overrides, supports modules without a `package.json`, and refuses
to initialize an incomplete instance. It uses the same locked PHP provisioner
as the host command and needs neither host Docker access nor a Docker socket.
Host and agent provisioning share `.ssdev-provision.lock`; locks are released
after failures and do not remain held for the agent session. Successful updates
prepare managed Composer metadata, `vendor/` files, and the configured
Silverstripe resources directory for the non-root agent without following
resource symlinks, changing unrelated asset permissions, or removing the managed
`dev-app` link. Agent preparation rejects a resources directory that resolves to
`public/assets` and refuses a symlinked `public` directory before recursive
permission changes. The current provisioner and configuration helper are mounted read-only at
runtime, so updates do not depend on a mutable image tag.

The command refuses to run in project mode. The host-side
`ssdev update-module-deps` command remains available separately. On Linux the
agent uses the host UID/GID and supplementary GID 33 in module mode; it does not
receive the host `/etc/passwd`, Docker socket, or home directory. The agent
environment retains the Silverstripe database, admin, environment-type, and
timezone settings; Apache-specific settings are not copied. On Linux, ssdev
refuses to start an agent when launched as root; use a regular user so bind-mounted
files remain writable. Credentials can
be supplied through a Compose override for the `agent` service; do not bake them
into an image.

A Git worktree's `.git` file points outside the mounted checkout. ssdev warns
when starting an agent in one; Git commands inside the agent require a regular
checkout. Instance isolation itself still works for worktrees.

## Direct Docker usage

The examples below use the rolling `8.4-apache` convention after the
corresponding workflow has published it and the GHCR package has been set to
**Public**. Until then, use an explicitly available build-specific tag or a local
image instead; do not assume a new rolling tag exists. Legacy `latest` tags are
not created by the workflow.
Mount the project into `/workspace` and pass credentials through the
environment:

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -e ANTHROPIC_API_KEY \
  ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache
```

For Copilot CLI, pass a token with the Copilot Requests permission through
`GH_TOKEN` (or `GITHUB_TOKEN`):

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -e GH_TOKEN \
  ghcr.io/syntro-opensource/ssdev-agent-copilot:8.4-apache
```

For OpenCode, pass your provider API key or mount an OpenCode configuration.
Override the default command with `bash` to use the tooling directly:

```sh
docker run --rm -it -v "$PWD:/workspace" ghcr.io/syntro-opensource/ssdev-agent-opencode:8.4-apache bash
```

Playwright browsers are stored in `/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`).
Run `playwright` directly, for example `playwright screenshot --browser chromium <url> <file>`.
`xvfb` is available for headed browser runs.
