# Testing

Run the complete suite with:

```sh
npm test
```

For a focused run:

```sh
npx jest cli.test.js --runInBand
```

`package.json` configures Jest as the test runner.

## PHP coding standards

Run PHPCS from the repository root with:

```sh
npm run phpcs
```

The npm script starts the default development container directly with Docker. Composer installs the development dependencies and PHPCS uses the repository's `phpcs.xml`; no running ssdev instance is required. GitHub Actions instead uses `shivammathur/setup-php` with PHP 8.4 and Composer, installs from `composer.lock`, and runs PHPCS directly. To apply the fixable formatting corrections, run:

```sh
npm run phpcbf
```

## Test organization

- `cli.test.js` spawns the real CLI to cover parsing, package configuration, command wiring, and Docker failures.
- `commands/*.test.js` covers command and provisioning behavior.
- `docker/**/*.test.js` covers Compose generation, instance discovery, agent naming, locking, and command proxying. `docker/agents/ssdev.test.js` covers the container-internal proxy's project/module execution, relative commands, arguments, stdio, native exec statuses and signals, handled-signal exit statuses, SIGPIPE, module `PWD` consistency, delegation, URL discovery, and invalid commands/configuration. `docker/agents/agentContext.test.js` and `docker/agents/agentStart.test.js` cover project/module context rendering, runtime variable substitution, environment-leak exclusion, once-only per-agent delivery, wrapper exec, Pi flag injection, argument passthrough, and fail-closed aborts. The container smoke suite also covers `/dev/tty`, interactive Bash job control, one Ctrl+C through a real pseudoterminal, and bounded failed-startup diagnostics.
- `docker/smoke-tests/*.test.js` covers mixed-attempt publishing artifacts, incompatible artifact rejection, stale-commit tag restrictions, and mocked smoke pull policies. `container-smoke.sh` also checks the proxy in every agent image as the non-root user, including local execution, allocated-TTY inheritance, and Docker-socket independence.
- Tests use temporary directories and fake Docker executables where isolation is needed.
- The deterministic real Docker scenarios in `docker/agent.integration.test.js` cover fresh real-Composer initialization in an empty volume, agent startup, successful and failing non-root dependency updates including proxy delegation, shared dependency/autoloader contents, environment variables, immediate Composer binary discovery, application URL reachability, asset permissions, and the managed development-app link. Run the fresh scenario with `SSDEV_DOCKER_INTEGRATION=1 npx jest docker/agent.integration.test.js --runInBand -t 'fresh module'`, or run all integration tests with `SSDEV_DOCKER_INTEGRATION=1 npx jest --runInBand`.

## Container image validation

The unified workflow runs `docker/smoke-tests/container-smoke.sh` for the host,
shared agent base, and every agent after building each exact hierarchy layer.
Separate native jobs check `linux/amd64` on `ubuntu-24.04` and `linux/arm64` on
`ubuntu-24.04-arm`; QEMU is not used. The checks cover PHP runtime/configuration
alignment, tools and Chromium startup, agent versions, non-root execution, UID/GID
overrides, default commands, container-internal proxy behavior, and clean stopping. No LLM credentials or network
requests to a model provider are needed. A final job combines the architectures
only after both validated build artifacts for that PHP version are present.

For local images, select platforms with `SSDEV_SMOKE_PLATFORMS`, for example:

```sh
SSDEV_SMOKE_PLATFORMS=linux/arm64 bash docker/smoke-tests/container-smoke.sh \
  host ssdev-local/silverstripe-dev:sha-local-8.4-apache 8.4
```

CI uses the Buildx `docker` driver and loads each image into the local Docker
store. Only the Silverstripe development build uses `pull: true`; child builds
use `pull: false` and inherit the exact locally built parent. CI sets
`SSDEV_SMOKE_PULL=0` and `SSDEV_SMOKE_PLATFORMS` to the single platform for each
native job, so smoke tests never pull images. A central wrapper passes
`--pull=never` to every smoke-test `docker run`; a missing local image fails without
triggering a registry request. Architecture-specific images are pushed only after
every smoke test passes. Local smoke tests use local images by default; set
`SSDEV_SMOKE_PULL=1` only when explicitly requesting the legacy pull fallback and
normal Docker run behavior.

The manifest job accepts architecture artifacts from different attempts within one
workflow run, provided their commit SHA, run ID, PHP version, and agent versions match.
Final build-specific tags use `sha-<commit>-<run>-<php>-apache`; attempt-specific tags
remain only on intermediate architecture images. Before promoting regular or
version-specific tags, the job verifies that the workflow commit is the current branch
HEAD. Outdated or unverifiable commits skip those tags while retaining build-specific
manifests. See [coding agent images](coding-agent-images.md#tags-and-publishing).
Publishing uses GHCR authentication and records the OCI source label on every
image. The one-time visibility setup requires all five packages to be **Public**.
The published `8.4-apache` images have been verified with anonymous AMD64/ARM64
pulls; authenticated CI alone does not prove anonymous access.

For real Docker integration tests, set `SSDEV_DOCKER_INTEGRATION=1` and provide
tagged references through `SSDEV_TEST_HOST_IMAGE`, `SSDEV_TEST_AGENT_IMAGE`,
`SSDEV_TEST_COPILOT_IMAGE`, `SSDEV_TEST_OPENCODE_IMAGE`, and
`SSDEV_TEST_AGENT_BASE_IMAGE`. The defaults are the GHCR `ssdev-host` and agent
images. The helper passes host and all agent references as global CLI options.
Use build-specific GHCR references for an exact, reproducible hierarchy;
explicit Docker Hub and custom registries remain supported, and registry ports
are supported. See
[coding agent images](coding-agent-images.md#validation) for the complete
publishing and migration policy.

When changing behavior, update the relevant user documentation in `docs/developer/` and these agent notes when the implementation flow changes.
