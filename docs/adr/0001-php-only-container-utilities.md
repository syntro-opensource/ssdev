# ADR-0001: PHP-only container utilities

## Status

Accepted

## Context

ssdev runs a Node.js CLI on the host, but the code executed inside ssdev
containers must work with the image's existing PHP runtime. Container
utilities previously mixed JavaScript, Bash, and PHP implementations and
required separate mounts for individual scripts. The host image already ships
PHP, Composer, and the `pcntl` extension; agent images inherit that runtime.

The container-internal `ssdev` proxy also needs to run a requested command as
the same process, preserving the controlling terminal, job control, standard
streams, native signal handling, and exit statuses without Docker access.

## Decision

All ssdev-authored container utilities are written in PHP and structured as a
single tree:

- `php/src/` contains reusable `Ssdev\` classes.
- `php/bin/` contains the thin executable entry points.
- The shared agent base image bakes the tree at `/opt/ssdev/php` and exposes the
  public container commands through `/usr/local/bin/ssdev` and
  `/usr/local/bin/ssdev-update-module-deps`, symlinked to the corresponding
  PHP entry points.
- The host-side CLI remains JavaScript/Node.js.

### `pcntl_exec` requirement

The container-internal proxy replaces itself with the requested command using
`pcntl_exec`. This is required to preserve the caller's terminal, process
group, job control, signals, standard streams, and native exit statuses without
a shell command string or a child-process signal-forwarding layer. The `pcntl`
extension is installed in the host image (and inherited by agent images), and
CI enables it for the PHPUnit job. On ZTS PHP builds (PHP 8.6 images),
`chdir()` is virtual, so the proxy execs a `/bin/sh` shim that performs the
real `cd` and `exec` in the same process.

### Delivery model

Utilities have two delivery paths:

- **Inline**: host-invoked utilities such as readiness probes and module
  provisioning are read from the checkout by `docker/phpSource.js` and passed
  as concatenated inline PHP source to `php -r` inside the host container.
  No host bind mounts are needed, so the executed code always matches the
  installed ssdev version. Module provisioning passes base64-encoded JSON
  payloads; readiness probes receive direct CLI arguments.
- **Baked or live-mounted**: agent containers use the baked `/opt/ssdev/php`
  tree. Module-mode agents additionally live-mount the host `php/` tree
  read-only over `/opt/ssdev/php`, so container utility changes follow the
  installed ssdev version without waiting for an image republish. Project-mode
  agents use the baked tree and require rebuilding and republishing the shared
  agent base and derived agent images for container utility changes.

The live mount replaces the earlier individual container utility mounts at
`/opt/ssdev/moduleProvisioning.php`, `/opt/ssdev/moduleConfig.js`, and
`/usr/local/bin/ssdev-update-module-deps`.

## Consequences

- Container utilities use one PHP runtime and share classes, tests, and
  conventions.
- The host and agent images must keep the `pcntl` extension available.
- Inline delivery keeps host-invoked utilities free of bind mounts; large
  assets or binaries must not be delivered this way.
- Project-mode agent utilities stay tied to the published image tag; module-mode
  agents follow the installed ssdev `php/` tree.
