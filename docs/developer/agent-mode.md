# Agent mode and parallel worktrees

Use agent mode when running multiple worktrees on the same machine. It works in both project and module modes, assigns available web server and database ports on `127.0.0.1`, and uses a stable, separate Compose project and volumes for each real working-directory path. Parallel checkouts with identical directory names remain isolated, and instances owned by another directory are rejected. Fixed `ports-host` and `ports-db` settings and service port overrides are replaced in agent mode. Agent mode requires Docker Compose 2.24.4 or newer for the `!override` merge tag.

Git worktrees are supported for instance isolation, but coding agents must work
exclusively in the mounted checkout. Do not create, switch to, or remove
worktrees inside the agent container. The webserver, database, and browser
environment belong to that checkout; a different worktree needs its own
externally created ssdev instance. A worktree's external `.git` metadata is not
mounted, so linked Git metadata may be unavailable. Do not repair or recreate
it. Leave other Git operations to the project, developer, and agent; ssdev
warns when it detects this layout.

```sh
ssdev up --agent
BASE_URL=$(ssdev url)
ssdev ports
ssdev down
```

`ssdev up` also prints the web URL in regular mode. `ssdev url` prints only the URL, and `ssdev ports` shows the actual published web and database addresses in either mode. Subsequent commands such as `ssdev exec` and `ssdev down` automatically select the running instance for the current directory. Stop an instance with `ssdev down` before switching modes. Volumes are retained across restarts unless you explicitly use `ssdev down --volumes`.

Unrelated Compose projects in the same directory are ignored before multiple-instance ambiguity is evaluated. Regular mode keeps its existing project name, configured ports, and volumes. Explicit instance mode labels take precedence; instances created by older ssdev versions fall back to the previous Compose project-name detection when mode metadata is absent, including legacy user instances whose ownership label is missing. When multiple TCP ports are published for the web service, the URL uses container port 80 if available, otherwise the lowest published TCP target port. Services without published ports are shown as `not published` by `ssdev ports`. If the web service has no published TCP port, startup still succeeds, but `ssdev url` cannot provide a direct URL.
