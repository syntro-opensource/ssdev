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

## PHP tests and coding standards

The test PHP version is the `test` field in `docker/php-versions.json` (currently 8.2) and must be one of `versions`. CI preparation validates the matrix and exports it; PHP lint, PHPUnit, and PHPCS jobs consume that version. Local npm scripts read the same field and run in the matching host image through `docker/php-tool.sh`, which uses the invoking user's UID/GID and writable `HOME` and `COMPOSER_HOME` directories so bind-mounted files keep host ownership on Linux and macOS:

```sh
npm run phpunit
npm run phpcs
npm run phpcbf
npm run phplint
```

Composer scripts `composer test`, `composer phpcs`, and `composer phpcbf` run PHPUnit, PHPCS, and PHPCBF directly after `composer install`. PHPUnit 11 uses `phpunit.xml`; source lives under `php/src` (`Ssdev\`) and tests under `php/tests` (`Ssdev\Tests\`). The host image includes `pcntl`, which the container proxy tests require. Run one test with:

```sh
composer test -- --filter ModuleConfigTest
```

PHPCS and PHPCBF target the structured `php/` tree with `phpcs.xml`. `npm run phplint` runs the same `find php -name '*.php' -print0 | xargs -0 -n1 php -l` lint inside the configured test host image, without Composer dependency installation.

GitHub Actions uses `shivammathur/setup-php` with the prepared test version, installs from `composer.lock`, and runs the tools directly. The PHPUnit job explicitly enables the `pcntl` extension.

Shared module configuration fixtures live in `php/tests/fixtures/module-config.json`. `php/tests/ModuleConfigTest.php` verifies the PHP resolver, and `commands/moduleConfig.test.js` verifies the JavaScript resolver and compares both implementations through `php/tests/support/moduleConfigBridge.php`.

`php/tests/ReadinessProbeTest.php` covers the container readiness probes, including HTTP/database reachability, provisioning lock handling, missing manifests, lock creation, error results, and the inline dispatcher output/exit statuses. Host readiness evaluation stays in `docker/readiness.test.js` with fake Docker.

`php/tests/ModuleProvisioningTest.php` covers the PHP-driven provisioning cases, including ensure/update behavior, initialization markers, module dependencies, development app handling, agent preparation, permission preparation, error paths, the inline entry, and the in-process payload entry. `php/tests/ModuleDependencyUpdaterTest.php` covers the container updater's module-mode refusal, argument rejection, configuration resolution, payload construction, Composer home handling, re-reading module settings, preserved development-app links, and provisioning failure propagation. `php/tests/ContainerProxyTest.php` covers the container-internal proxy's project/module execution, relative commands, arguments, stdio, native exec statuses and signals, handled-signal exit statuses, SIGPIPE, module `PWD` consistency, updater delegation, URL discovery, help, and invalid commands/configuration. `php/tests/AgentConfigCopyTest.php` covers user configuration copying, symlink validation, protected paths, mount-point checks, atomic replacement, and the internal copy utility. `php/tests/AgentEntrypointTest.php` covers agent detection, mode handling, HOME fallback, error messages, instruction injection, and `pcntl_exec` target execution. Host payload construction and Compose invocation stay in `commands/moduleProvisioning.test.js`.

## Test organization

- `cli.test.js` spawns the real CLI to cover parsing, package configuration, command wiring, and Docker failures.
- `commands/*.test.js` covers command and provisioning behavior.
- `docker/**/*.test.js` covers Compose generation, instance discovery, agent naming, locking, readiness evaluation, and host command proxying. The container smoke suite also covers mode-specific native instruction installation, personal-content preservation, repeated launches, missing/unknown modes, symlink safety, `/dev/tty`, interactive Bash job control, one Ctrl+C through a real pseudoterminal, and bounded failed-startup diagnostics.
- `docker/smoke-tests/*.test.js` covers mixed-attempt publishing artifacts, incompatible artifact rejection, stale-commit tag restrictions, and mocked smoke pull policies. `container-smoke.sh` also checks the PHP proxy in every agent image as the non-root user, including PHP syntax, `pcntl` availability, local execution, allocated-TTY inheritance, and Docker-socket independence.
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
