# Silverstripe and coding-agent images

The container sources and coordinated publishing workflow live in ssdev. The
workflow is `.github/workflows/docker-images.yml`; the obsolete
`docker-agents.yml` workflow has been removed.

## Image hierarchy

```text
syntrocontainer/silverstripe-dev:<host-version>
    |
    +-- ssdev host container
    |
    +-- syntrocontainer/ssdev-agent-base:<host-version>
            |
            +-- syntrocontainer/ssdev-agent-pi
            +-- syntrocontainer/ssdev-agent-copilot
            +-- syntrocontainer/ssdev-agent-opencode
```

The host sources are in `docker/silverstripe-dev/`. They were migrated from
`container/silverstripe-dev` in
[`syntro-opensource/workflows`](https://github.com/syntro-opensource/workflows/tree/master/container/silverstripe-dev),
commit `d4f6b06a7e2ada42eef232819cafd702ef11833e`. The host retains PHP, its
extensions and configuration, Composer, Apache, and the existing environment.
The host keeps the upstream `USER www-data`; normal host processes, Composer,
and Apache use that default. ssdev runs module provisioning with a root-only
Compose override to prepare managed files for `www-data` and the agent. See
[the host guide](../developer/hostcontainer.md) for the permission contract.

The shared agent base inherits `SSDEV_HOST_IMAGE`, resets inherited Apache
entrypoint/command/healthcheck/stop settings, and provides the common tooling.
It does not install a second PHP runtime or distribution PHP packages. The
agent images inherit `BASE_IMAGE` and contain only their agent-specific npm
installation and configuration. They run as non-root `agent` (UID/GID 1000),
with `HOME=/home/agent` and `/workspace` as the default directory.

Shared tools remain Node.js 24/npm, Python 3/pip/venv, `uv`/`uvx` 0.14.0,
Playwright 1.66.1 with Chromium and Xvfb, GitHub CLI 2.108.0, Git, ripgrep, jq,
make, curl/wget, OpenSSH client, zip/unzip, and the existing ssdev provisioning
helpers. Node.js is installed from NodeSource on the inherited Debian base;
distribution PHP packages are not installed, so the host's inherited PHP
extension set remains authoritative. The pinned agent versions are Pi 1.11.0,
Copilot CLI 1.0.129, and OpenCode 2.6.7. Credentials are supplied at runtime,
never baked into images.

## Central PHP runtime matrix

`docker/php-versions.json` is the authoritative build matrix. It contains PHP
8.2, 8.3, 8.4, 8.5, and 8.6, with 8.4 as ssdev's default. Every host, agent-base,
and agent build in the workflow derives its runtime from this file. It is not a
CLI allowlist; custom host versions and explicit agent tags remain supported.
The upstream reference is the
[PHP runtime matrix](https://github.com/syntro-opensource/workflows/blob/master/.github/workflows/internal_build_containers.yml).
Adding a runtime requires updating the central JSON file, not separate workflow
matrices.

## Local hierarchy build

Use isolated local tags and pass each exact parent reference to the child build.
The repository root is the context for agent builds because they copy ssdev's
provisioning helpers:

```sh
HOST=ssdev-local/silverstripe-dev:sha-local-8.4-apache
BASE=ssdev-local/ssdev-agent-base:sha-local-8.4-apache

docker build --build-arg PHP_VERSION=8.4 -t "$HOST" docker/silverstripe-dev
docker build -f docker/agents/base.Dockerfile \
  --build-arg SSDEV_HOST_IMAGE="$HOST" -t "$BASE" .
docker build -f docker/agents/pi.Dockerfile \
  --build-arg BASE_IMAGE="$BASE" \
  -t ssdev-local/ssdev-agent-pi:sha-local-8.4-apache .
docker build -f docker/agents/copilot.Dockerfile \
  --build-arg BASE_IMAGE="$BASE" \
  -t ssdev-local/ssdev-agent-copilot:sha-local-8.4-apache .
docker build -f docker/agents/opencode.Dockerfile \
  --build-arg BASE_IMAGE="$BASE" \
  -t ssdev-local/ssdev-agent-opencode:sha-local-8.4-apache .
```

The `PI_VERSION`, `COPILOT_VERSION`, and `OPENCODE_VERSION` build arguments can
be overridden for a local test. CI overrides `SSDEV_HOST_IMAGE` and `BASE_IMAGE`
with the exact architecture-specific images produced earlier in the same workflow
run; it never uses mutable rolling tags as intermediate dependencies.

CI uses native AMD64 (`ubuntu-24.04`) and ARM64 (`ubuntu-24.04-arm`) runners and
does not configure QEMU. Each architecture job uses the Buildx `docker` driver,
loads every layer into the local Docker store, and smoke-tests the complete
host → base → agents hierarchy without registry pulls. Only the host build uses
`pull: true`; child builds use the exact local parent with `pull: false`.
Architecture-specific images are pushed after all smoke tests pass. The job then
uploads structured build metadata containing the original build ID, image
references, pinned agent versions, and exact pushed manifest digests. A final per-PHP
job requires both architecture artifacts before creating multi-platform manifests
with Docker Buildx.

## Tags and publishing

The public repositories remain unchanged. The workflow uses these tags:

| Image | Rolling/runtime tag | Version-specific tag | Build-specific tag |
| --- | --- | --- | --- |
| `syntrocontainer/silverstripe-dev` | `<php>-apache` | none | `sha-<commit>-<run>-<php>-apache` |
| `syntrocontainer/ssdev-agent-base` | `<host-version>` | none | same unique build identity |
| each `syntrocontainer/ssdev-agent-*` | `<host-version>` | `<agent-version>-<host-version>` | same unique build identity |

The run ID makes repeated workflow runs distinct. Architecture jobs use
`sha-<commit>-<run>-<attempt>-<arch>-<php>-apache` for intermediate references.
After both architectures pass validation, the final job creates the corresponding
multi-platform `sha-<commit>-<run>-<php>-apache` manifests. The attempt is kept in
intermediate references but excluded from final tags so an architecture retry can
reuse the other architecture's artifact. Artifacts must have matching commit SHA,
workflow run ID, PHP version, and agent versions; their exact recorded digests are
still used. Regular and version-specific tags are created only after both validated
architecture artifacts are present. No generic `latest` or version-only tags are
created, and existing legacy tags are not deleted. The agent name is never added to
a tag. Availability of a new runtime tag depends on a successful workflow run; this
change does not assert that unpublished tags already exist.

Publishing is branch-dependent:

| Branch | Host regular tag | Agent base rolling tag | Agent rolling/version tags | Build-specific tags |
| --- | --- | --- | --- | --- |
| `master` | publish | publish | publish | publish |
| `update-docker-images-for-agents` | do not publish | publish temporarily | publish temporarily | publish |
| `add/included-coding-agents` | do not publish | publish temporarily | publish temporarily | publish |
| any other branch | do not publish | do not publish | do not publish | publish isolated tags only |

The temporary agent exceptions must be removed after the migration reaches
`master`. Regular Silverstripe runtime tags remain under the upstream workflows
repository until then. Docker Hub authentication continues to use
`DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`.

The unified workflow runs on relevant pushes, manual dispatch, and every Monday
at 00:00 UTC (`0 0 * * 1`). It builds `linux/amd64` and `linux/arm64` in separate
native jobs for every version in the central PHP matrix. Each job runs the complete
host → base → agents hierarchy and all smoke tests on its own runner. Structured
validation artifacts are uploaded only after every smoke test and architecture
push passes. The final per-PHP job checks both artifacts, uses their recorded
`repository@sha256:<digest>` references, and creates each image's applicable tags
in one `docker buildx imagetools create` invocation with multiple `-t` flags. It
does not run redundant `imagetools inspect` calls or reconstruct references from
the publishing attempt. Artifact names are stable across run attempts, so
“Re-run failed jobs” can repeat publishing without rebuilding successful images;
repeating an already completed tag operation is idempotent. Inline Buildx caches
are embedded in the architecture images and imported from the exact local parent
for each child build. The GHA and local cache-export backends are not supported
by the `docker` driver on classic runners, so no unsupported cross-run cache
export is attempted. A workflow-level concurrency group remains in place, and the
publishing job additionally fetches the current branch HEAD before promoting any
regular or version-specific tag. If the workflow commit is outdated, or the HEAD
cannot be verified, promotion is skipped with an informational message; build-specific
manifests are still created. This protects rolling tags when an older workflow run is
manually retried. Independent publishing retries can use artifacts from different
run attempts without rebuilding successful architecture images.

## Validation

`docker/smoke-tests/container-smoke.sh` checks PHP alignment and configuration,
Composer, Apache, the shared tools, browser startup (including Chromium), agent
versions, non-root behavior, UID/GID overrides, default commands, and clean
stopping. Set `SSDEV_SMOKE_PLATFORMS=linux/amd64,linux/arm64` to select platforms
for a local run. CI sets `SSDEV_SMOKE_PULL=0` and selects one platform per native
job. A central container-run wrapper adds `docker run --pull=never` to every smoke-test
container in this mode. Every image is loaded locally before testing, and a missing
image fails without any registry access. Set `SSDEV_SMOKE_PULL=1` only to explicitly
enable the legacy pull fallback and normal Docker run behavior for local debugging.

The real Docker integration tests can use the exact migration hierarchy through
`SSDEV_TEST_HOST_IMAGE`, `SSDEV_TEST_AGENT_IMAGE`,
`SSDEV_TEST_COPILOT_IMAGE`, `SSDEV_TEST_OPENCODE_IMAGE`, and
`SSDEV_TEST_AGENT_BASE_IMAGE`. Each reference must include a tag; registry ports
are supported. The helper converts host and all three agent references into
global ssdev CLI arguments. Use `SSDEV_DOCKER_INTEGRATION=1` to opt in. During
migration, use build-specific host/agent references rather than relying on the
upstream host's mutable runtime tags. See [testing](testing.md).

Images built from the same source runtime are aligned, but locally cached images
or independently pulled mutable tags can differ. ssdev does not query a registry
or infer PHP versions from image names or metadata.

## Final migration checklist

1. Verify successful builds of the complete hierarchy for every matrix runtime
   and both architectures.
2. Verify container smoke tests and ssdev project/module integration tests.
3. Verify availability of the new agent rolling and version-specific tags.
4. Merge the consolidated implementation into `master` (not part of this change).
5. Verify ssdev publishes the regular Silverstripe runtime tags from `master`.
6. Coordinate retirement of the old Silverstripe publishing workflow in
   `syntro-opensource/workflows` separately; do not modify that repository here.
7. Remove the temporary agent publishing exceptions for the implementation and
   integration branches.
8. Verify existing consumers still resolve their unchanged image references.
