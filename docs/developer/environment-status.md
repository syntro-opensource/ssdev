# Environment status and readiness

`ssdev status` and `ssdev wait` inspect the environment owned by the current
working directory. They work in project and module mode, with regular and agent
mode isolation, and never start, stop, provision, or repair services.

## Inspect status

```sh
ssdev status
ssdev status --json
```

Human-readable output includes the instance, lifecycle state, mode, agent-mode
setting, readiness, URL, and individual checks. JSON output is one object on
stdout; diagnostics and failures go to stderr. An absent environment is a
successful query, not an error:

```json
{
  "instance": null,
  "state": "absent",
  "mode": "project",
  "agentMode": false,
  "ready": false,
  "url": null,
  "failedServices": [],
  "checks": {
    "containers": "absent",
    "health": "unknown",
    "web": "unknown",
    "database": "unknown",
    "provisioning": "unknown"
  },
  "pending": ["environment"]
}
```

A running module environment can look like this:

```json
{
  "instance": "ssdev-agent-example-a41c9e",
  "state": "running",
  "mode": "module",
  "agentMode": true,
  "ready": true,
  "url": "http://127.0.0.1:49152",
  "failedServices": [],
  "checks": {
    "containers": "ready",
    "health": "ready",
    "web": "ready",
    "database": "ready",
    "provisioning": "ready"
  },
  "pending": []
}
```

### Stable JSON fields

| Field | Meaning |
| --- | --- |
| `instance` | Resolved Compose project identifier, or `null` when absent. |
| `state` | Lifecycle state: `absent`, `starting`, `running`, `failed`, or `stopped`. |
| `mode` | Effective development mode, `project` or `module`. Instance labels take precedence over current CLI defaults; an absent environment uses the current effective configuration. |
| `agentMode` | Whether the discovered instance uses agent-mode isolation. |
| `ready` | Whether every required readiness check passes. Lifecycle state and readiness are independent. |
| `url` | Published application URL selected like `ssdev url`, or `null` when no TCP web port is published or the host container is not running. |
| `failedServices` | Required services individually found `exited` or `dead`, excluding fully stopped environments and active replacements/restarts. |
| `checks` | Readiness details described below. |
| `pending` | Stable check names that are not ready, or `environment` when absent. |

`checks.containers` is `absent`, `stopped`, `failed`, `pending`, or `ready`.
`checks.health` is `unknown`, `pending`, `ready`, or `unhealthy`; it reflects
configured Docker health checks. `checks.web` and `checks.database` are
`unknown`, `pending`, `unavailable`, or `ready`. `checks.provisioning` is
`not-applicable` in project mode and `unknown`, `pending`, `incomplete`, or
`ready` in module mode.

A running container with an unhealthy health check therefore has
`state: "running"`, `ready: false`, and `checks.health: "unhealthy"`.
`starting` means the required containers are not all running and are not all
stopped or failed. `failed` means at least one required service is `exited` or
`dead` while the environment is not fully stopped; `failedServices` names it.
Active replacements and restarts are not treated as failures. `stopped` means
both required containers are stopped. Unrelated Compose projects and instances
owned by another directory are ignored. Multiple owned projects in this directory, Docker connectivity
failures, and other query errors produce a non-zero exit instead of an absent
status.

Readiness requires running `host` and `database` containers, healthy configured
health checks, a reachable webserver, and a database TCP connection. In module
mode it also requires the initialized marker, `.ssdev-base-composer.json`,
`composer.json`, and `vendor/autoload.php`. Inspection opens an existing
`.ssdev-provision.lock` read-only and takes a shared non-blocking lock; an active
exclusive provisioning lock reports `pending`. The lock is never created by
inspection, and required files are checked only while that lock is held.
The web probe accepts any valid HTTP response, including HTTP 4xx and 5xx
responses: application errors do not make the infrastructure unready. Its
absolute deadline covers connection setup and headers, and the connection is
closed after valid headers without consuming a streaming body. If no web port is
published, the probe runs inside the host container and `url` remains `null`.
Inspection uses read-only Docker and PHP probes; it does not run module
provisioning. Expected probe states are explicit results; unexpected Docker
execution failures are query errors. Known unhealthy services return a terminal
error before HTTP or database probes. If a probe exhausts the overall deadline,
its check remains `pending` and no later probes are started; timeout diagnostics
identify outstanding checks such as the webserver.

## Wait for readiness

```sh
ssdev wait
ssdev wait --timeout 120
ssdev wait --timeout 30.5
```

The default timeout is **120 seconds**. Timeout is a non-negative number of
seconds. Zero performs one complete inspection with normal per-check limits and
no polling: ready returns `0`, terminal/query errors return `1`, and pending
checks return `2`. Other checks are sequential and individually bounded by the
remaining deadline. Polling stops as soon as the environment is ready.

Exit behavior for scripts:

| Exit | Meaning |
| --- | --- |
| `0` | `status` completed a query, including absent/stopped status; or `wait` found the environment ready. |
| `1` | A query/Docker/ownership/probe execution error, invalid timeout, missing/stopped environment, failed required service, unhealthy container, or incomplete provisioning. |
| `2` | `wait` reached its timeout with checks still outstanding. The stderr message names those checks without credentials. |

`wait` is silent on success. Missing/stopped environments, failed required
services, and terminal unhealthy/provisioning failures return promptly rather
than waiting for the full timeout. A failed-service error names the service on
stderr.

For unattended workflows:

```sh
ssdev up --agent
ssdev wait --timeout 120 || exit $?
ssdev status --json
```

See [agent mode](agent-mode.md) for isolated worktrees and
[module development](modules.md) for module provisioning.
