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
ssdev --host-version 8.4-apache --pi-version 1.11.0-8.4-apache agent pi
```

The unified container workflow publishes all five ssdev-owned images to GHCR,
including a rolling `<host-version>` tag and a version-specific
`<agent-version>-<host-version>` tag for each agent. The agent name is not part
of the tag. The published GHCR packages support anonymous pulls. Availability
of additional tags depends on a successful publishing run. See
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

## Generated environment context

Before the first task of every `ssdev agent` run, the agent image entrypoint
(`docker/agents/agent-context.js`, baked into the base image) renders a short
Markdown context from the effective `SSDEV_MODE`, `SSDEV_PROJECT_DIR`,
`SSDEV_APP_DIR`, `SSDEV_VENDOR_DIR`, `SSDEV_BIN_DIR`, and `SSDEV_APP_URL`
values into the container-local `$HOME/.ssdev-context/` directory. Project and
module modes get different guidance: module mode distinguishes the editable
checkout from the generated application and documents `ssdev.module-deps`
updates. The context contains only those six values — never credentials or
other environment variables — and an unsafe `SSDEV_APP_URL` (embedded
credentials, any query or fragment component, or credential-like path
components) aborts the run instead of starting the agent. Nothing is written
into the checkout or the generated application. Direct runs must pass a URL
reachable from inside the container (e.g. a published webserver port); the
`host` hostname only resolves under `ssdev agent` Compose networking.

Delivery is additive and uses each agent's native mechanism, so existing
project and user instructions are preserved:

| Agent | Mechanism |
| --- | --- |
| Pi | `--append-system-prompt $HOME/.ssdev-context/context.md` (additive; for a trusted project with `.pi/APPEND_SYSTEM.md`, that file's contents are merged into the flag input, since the flag otherwise replaces Pi's discovery of it). Trust must be established by the user before the first run: pass `--approve`, record the project in `~/.pi/agent/trust.json`, or set `defaultProjectTrust: "always"`. With Pi's default `ask` policy and no stored decision, the project file is not injected on the first run (the entrypoint treats unresolved trust as untrusted); it is merged from the next run on once approval is stored |
| GitHub Copilot CLI | `$COPILOT_HOME/copilot-instructions.md` (or `~/.copilot/`), managed block refreshed on each run, existing user content preserved |
| OpenCode | `instructions` entry in `opencode.json` under `$XDG_CONFIG_HOME` (when absolute) or `$HOME/.config` (existing keys and entries preserved, added once) |

No ssdev skills are bundled and no skill contents are injected. User
arguments are passed through unchanged.

## Development environment and Composer tools

Agents started by `ssdev agent` receive the following variables in both
interactive and unattended sessions:

| Variable | Project mode | Module mode |
| --- | --- | --- |
| `SSDEV_MODE` | `project` | `module` |
| `SSDEV_PROJECT_DIR` | `/var/www/html` | `/workspace/module` |
| `SSDEV_APP_DIR` | `/var/www/html` | `/var/www/html` |
| `SSDEV_VENDOR_DIR` | `/var/www/html/vendor` | `/var/www/html/vendor` |
| `SSDEV_BIN_DIR` | `/var/www/html/vendor/bin` | `/var/www/html/vendor/bin` |
| `SSDEV_APP_URL` | `http://host` | `http://host` |

`SSDEV_APP_URL` addresses the internal Compose `host` service, rather than a
published host port. The values follow the effective mode when an existing
ssdev instance is reused.

The shared agent image appends `/var/www/html/vendor/bin` to the existing
`PATH`. Arbitrary Composer-installed development tools are therefore
discoverable without a hardcoded tool list, while existing system and agent
executables retain precedence:

```sh
echo "$SSDEV_MODE"
command -v phpunit
phpunit --version
command -v phpstan
phpstan --version
curl "$SSDEV_APP_URL"
```

The binary directory does not need to exist at startup. Binaries installed
later, including through `ssdev update-module-deps`, are discovered in the
existing agent session without a restart. In module mode the generated
application remains authoritative for Composer dependencies; the module
checkout's `vendor/bin` is not added globally, so execute module-local binaries
explicitly when required. The agent's working directory remains
`/var/www/html` in project mode and `/workspace/module` in module mode. Use
`ssdev run` or `ssdev exec` for application-level commands; the proxy selects
`SSDEV_APP_DIR` without changing the caller's directory. Direct tool invocations
retain their native configuration discovery behaviour. Frontend tools continue
to use the repository's package-manager scripts; `node_modules/.bin` is not
added globally.

## Container-internal ssdev proxy

Every Pi, Copilot CLI, and OpenCode image includes `/usr/local/bin/ssdev` on its
standard `PATH`. This is a lightweight proxy for the current agent container,
not the host-side ssdev CLI. It needs no Docker, Docker Compose, or Docker
socket access and does not provision environments or install dependencies.

| Command | Container-internal behaviour |
| --- | --- |
| `ssdev run -- <command>` | Execute locally in `SSDEV_APP_DIR`. |
| `ssdev exec -- <command>` | Identical to `run`. |
| `ssdev run host -- <command>` | Same as `run`; `host` is only an alias. |
| `ssdev exec host -- <command>` | Same as `exec`; `host` is only an alias. |
| `ssdev update-module-deps` | Delegate to `ssdev-update-module-deps` in module mode. |
| `ssdev url` | Print `SSDEV_APP_URL` for internal access. |
| `ssdev --help` / `ssdev help` | Show the supported subset and execution context. |

For example:

```sh
ssdev run -- composer show
ssdev exec -- vendor/bin/phpunit
ssdev exec host -- phpstan analyse "$SSDEV_PROJECT_DIR/src"
ssdev update-module-deps
curl "$(ssdev url)"
```

The application’s `vendor/bin` directory is already on `PATH` in these images,
so the `phpstan` example needs no absolute path. The proxy’s
`update-module-deps` form accepts no additional arguments. It delegates to the
existing updater, which uses the module manifest and configuration captured at
agent launch; host-side global options are not parsed inside the container.

`run` and `exec` use Bash `exec -- "$@"` after `cd -P`, without reconstructing
or evaluating a shell command string. Arguments, environment variables, standard
input, output, error, controlling terminal, job control, exit statuses, and
native signals are preserved without a child-process or signal-forwarding layer.
Commands run as the existing non-root agent user, and the caller's working
directory is unchanged. The child's `PWD` is set to the effective `SSDEV_APP_DIR`, while
`SSDEV_PROJECT_DIR` and all other ssdev environment variables are preserved. In
module mode the caller remains in `/workspace/module`, while proxy commands
execute in `/var/www/html`; project mode uses `/var/www/html` for both. Module dependency
updates are unsupported in project mode and return an error. Lifecycle and
infrastructure commands such as `up`, `serve`, `down`, `build`, and `pull`, and
services other than the `host` alias, are rejected. Other host-side commands,
including `agent`, `init`, `print`, `ports`, `status`, and `wait`, are
intentionally outside the proxy subset. Use the host-side CLI from the host
machine for those operations.

The internal proxy inherits the existing agent TTY and its standard streams; it
does not allocate or configure a TTY itself.

Inside a module-mode agent, run `ssdev update-module-deps` (or the existing
`ssdev-update-module-deps` command) to synchronize the mounted Silverstripe
installation with the module's current `ssdev.module-deps` settings. The updater
re-reads `package.json` on every invocation, preserves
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

The examples below use the published rolling `8.4-apache` GHCR tags, verified
for anonymous AMD64 and ARM64 pulls. For other runtimes, use an explicitly
available tag or a local image; older PHP versions may not have corresponding
GHCR agent images. Legacy `latest` tags are not created by the workflow.
Mount the project into `/workspace` and pass credentials through the
environment:

The agent entrypoint requires the `SSDEV_*` environment variables (as set by
`ssdev agent`); pass them for direct runs, and pass the agent name explicitly
(e.g. `pi`, not just flags) so the entrypoint can inject the context, e.g. project mode:

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -e ANTHROPIC_API_KEY \
  -e SSDEV_MODE=project -e SSDEV_PROJECT_DIR=/workspace -e SSDEV_APP_DIR=/workspace \
  -e SSDEV_VENDOR_DIR=/workspace/vendor -e SSDEV_BIN_DIR=/workspace/vendor/bin \
  -e SSDEV_APP_URL=http://localhost:8080 \
  ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache
```

For Copilot CLI, pass a token with the Copilot Requests permission through
`GH_TOKEN` (or `GITHUB_TOKEN`):

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -e GH_TOKEN \
  -e SSDEV_MODE=project -e SSDEV_PROJECT_DIR=/workspace -e SSDEV_APP_DIR=/workspace \
  -e SSDEV_VENDOR_DIR=/workspace/vendor -e SSDEV_BIN_DIR=/workspace/vendor/bin \
  -e SSDEV_APP_URL=http://localhost:8080 \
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
