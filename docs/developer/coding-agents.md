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

## User configuration and isolated native homes

Each agent can use a complete native configuration directory owned by the host
user. The default layout is:

```text
~/.ssdev/
├── config.json                 # optional; ssdev settings only
└── agents/
    ├── pi/
    │   └── skills/
    ├── copilot/
    │   ├── agents/
    │   └── skills/
    └── opencode/
        └── skills/
```

The selected source directory and its missing parents are created with
user-only permissions when needed. Existing configuration files are preserved;
ssdev does not generate `config.json` or write into the development checkout.
Set `SSDEV_CONFIG_DIR` to use another root, including for isolated tests:

```sh
SSDEV_CONFIG_DIR=/custom/path ssdev agent pi
```

A relative `SSDEV_CONFIG_DIR` is resolved against the host home directory. The
optional `config.json` can select one directory per agent:

```json
{
  "agents": {
    "pi": { "configDir": "agents/pi" },
    "copilot": { "configDir": "agents/copilot" },
    "opencode": { "configDir": "agents/opencode" }
  }
}
```

For example, reuse an existing Pi installation without copying it on the host:

```json
{
  "agents": {
    "pi": { "configDir": "/Users/developer/.pi/agent" }
  }
}
```

Relative `configDir` values are resolved against the configuration root;
absolute values may point outside it. Project `package.json` settings cannot
select host directories or grant mounts. Malformed JSON, invalid `configDir`
values, and unreadable selected sources produce actionable errors on stderr.
The filesystem root, the host home or its parent, the development checkout,
and the Docker socket or its parent are refused as sources.

**Trust boundary:** the entire selected tree is readable by the agent, including
any native authentication files, trust records, history, caches, executable
content, and unknown files placed there. Do not point it at an untrusted local
installation. Use a dedicated directory for a narrower selection. ssdev does
not discover local installations automatically, scan or redact contents, forward
host secrets, or mount unrelated agent directories.

For each launch, only the selected source is bind-mounted read-only at
`/opt/ssdev/user-config`. The image entrypoint copies it into a fresh writable
native directory before executing the original command:

| Agent | Default host source | Writable container destination |
| --- | --- | --- |
| Pi | `~/.ssdev/agents/pi/` | `$HOME/.pi/agent/` |
| GitHub Copilot CLI | `~/.ssdev/agents/copilot/` | `$HOME/.copilot/` |
| OpenCode | `~/.ssdev/agents/opencode/` | `$HOME/.config/opencode/` |

Personal skills and Copilot profiles keep their native structure, for example
`~/.ssdev/agents/pi/skills/review/SKILL.md` and
`~/.ssdev/agents/copilot/agents/reviewer.agent.md`. Repository skills and
`.github/agents/` profiles remain in the mounted checkout.

On Linux, the container user and `HOME` follow the host UID/GID override; when
`HOME=/tmp`, the destinations are below `/tmp`. On macOS hosts the container's
non-root home is used. Native CLI environment variables are left untouched;
ssdev always prepares the standard destinations above. Missing or empty sources
are valid and allow a clean start. Existing runtime copies are replaced only in
the container lifecycle; persistent bind-mounted native destinations and
project/source overlaps are refused.

The copy preserves nested directories, dotfiles, arbitrary filenames, native
formatting, executable bits, and relative references. Working relative symlink
chains whose complete targets stay inside the selected tree are preserved.
Absolute, external, dangling, cyclic, or otherwise unsupported links are skipped
with a warning on stderr; ssdev never dereferences them into the checkout or
source configuration. Imported scripts are copied but never executed during
preparation. A required copy failure stops startup with a non-zero status.

The writable copy belongs to that agent container and is discarded with it.
Settings changes, trust decisions, sessions, history, caches, and newly installed
skills do not persist. Every concurrent agent, project, or worktree gets an
independent copy. Host files are read again on the next launch and are
authoritative; normal sessions never synchronize changes back. Project skills
and repository Copilot profiles remain in the mounted checkout and retain native
discovery. Personal `skills/` directories and Copilot `agents/` profiles are
copied only for their selected agent. The CLI owns discovery, validation,
precedence, trust, and tool approval; ssdev does not parse native commands or
add trust flags. The copy step itself does not generate context files.

Before replacing a runtime copy, ssdev inspects the destination, its existing
ancestors, and nested entries for mount points. A persistent mount or a failed
inspection aborts replacement without deleting existing files. Relative links
with missing intermediate directories are unsupported even when `..` would
normalize to an existing target; valid internal links and chains are preserved.

## Mode-specific native instructions

Current ssdev agent images contain independent `project.md` and `module.md`
files under `/opt/ssdev/agent-instructions/<agent>/`. After the fresh native
configuration copy and before target execution, the entrypoint uses only
`SSDEV_MODE` to select context:

| `SSDEV_MODE` | Action |
| --- | --- |
| `project` | Install `project.md`. |
| `module` | Install `module.md`. |
| Unset, empty, or unknown | Skip context preparation and run the original command. |

The native destinations are:

| Agent | Native instruction file |
| --- | --- |
| Pi | `$HOME/.pi/agent/AGENTS.md` |
| GitHub Copilot CLI | `$HOME/.copilot/copilot-instructions.md` |
| OpenCode | `$HOME/.config/opencode/AGENTS.md` |

The entrypoint always uses a fresh configuration copy. If that copy contains personal
instructions, the result is the ssdev text, two newline characters, then the
original personal content byte-for-byte. Personal Markdown is never parsed or
filtered, even when it exactly matches an ssdev file. With no source mount, an
empty fresh copy is used, so repeated launches install only the selected static
text and never append previous output. Only the disposable native file is
changed. The copy and replacement reject persistent mounts, symlinked or
non-regular destinations, and read or write failures with a diagnostic and
non-zero status. A usable original `HOME` is preserved for the executed command;
if ssdev must select a fallback, the command receives that same fallback. No
other `SSDEV_*` variable is required for this preparation.

For direct Docker use, pass `-e SSDEV_MODE=project` or `-e SSDEV_MODE=module`
to enable injection. Without a recognized mode, the command runs unchanged.
When injection is enabled without a mounted configuration source, the entrypoint
prepares a fresh empty native configuration directory. Configuration files
preinstalled in that directory are removed. Custom images must provide their
configuration through the supported read-only `/opt/ssdev/user-config` mount.
A custom or older image needs its corresponding entrypoint, PHP container
utility tree, and both files at the path above to offer this feature; ssdev
does not generate them at runtime.

The CLI owns native trust, discovery, precedence, and permissions. Configure
project trust in native settings or supply your own arguments, including Pi's
`--approve` where desired. Leave Pi's `SYSTEM.md`, `APPEND_SYSTEM.md`, and trust
store alone; do not edit OpenCode JSON or Copilot instruction-directory
settings. ssdev adds no flags, configures no providers, and does not enumerate
MCP tools. User overrides may suppress instructions, and no guarantee is made
about the model's actual input or behaviour.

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

Container utilities are PHP-only and structured under `php/src` (`Ssdev\`
classes) and `php/bin` (executable entry points). Host-invoked utilities such as
readiness probes and module provisioning are passed inline as PHP source; agent
utilities are baked into `/opt/ssdev/php` and, in module mode, live-mounted from
the host `php/` tree. The shared agent image exposes the public container
commands `/usr/local/bin/ssdev` and `/usr/local/bin/ssdev-update-module-deps`.
See [ADR-0001](../adr/0001-php-only-container-utilities.md).

The proxy is the PHP executable `php/bin/container-proxy.php` backed by
`Ssdev\ContainerProxy`. `run` and `exec` validate the arguments and environment,
change to the effective `SSDEV_APP_DIR`, and replace the proxy process with the
requested command using `pcntl_exec`, without reconstructing or evaluating a
shell command string. Arguments, environment variables, standard input, output,
error, controlling terminal, job control, exit statuses, and native signals are
preserved without a child-process or signal-forwarding layer.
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
permission changes. The structured PHP container utility tree is baked into the agent image at
`/opt/ssdev/php` and exposed through `/usr/local/bin/ssdev` and
`/usr/local/bin/ssdev-update-module-deps`, both symlinked to their entry points
under `/opt/ssdev/php/bin`. In module mode, ssdev live-mounts the host `php/`
tree read-only over `/opt/ssdev/php` so proxy and updater changes follow the
installed ssdev version instead of relying on a mutable image tag; project-mode
agents use the baked tree. This replaces the previous individual mounts at
`/opt/ssdev/moduleProvisioning.php`, `/opt/ssdev/moduleConfig.js`, and
`/usr/local/bin/ssdev-update-module-deps`.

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

Direct Docker commands need no configuration. To reuse a host directory, mount
only that directory read-only at the staging path; the image entrypoint copies
it before running the requested command:

```sh
docker run --rm -it \
  -v "$PWD:/workspace" \
  -v "$HOME/.ssdev/agents/pi:/opt/ssdev/user-config:ro" \
  ghcr.io/syntro-opensource/ssdev-agent-pi:8.4-apache
```

The same trust boundary and ephemeral-copy rules apply to direct Docker use.
Overriding the entrypoint explicitly, as with `--entrypoint bash`, bypasses the
copy step and leaves the command unchanged.

Playwright browsers are stored in `/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`).
Run `playwright` directly, for example `playwright screenshot --browser chromium <url> <file>`.
`xvfb` is available for headed browser runs.
