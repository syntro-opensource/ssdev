# ssdev - A Simple yet Powerful Silverstripe Development Environment Manager 🚀

[![npm](https://img.shields.io/npm/v/ssdev)](https://www.npmjs.com/package/ssdev)
[![npm](https://img.shields.io/npm/dt/ssdev)](https://www.npmjs.com/package/ssdev)
![NPM](https://img.shields.io/npm/l/ssdev)
[![Tests](https://github.com/syntro-opensource/ssdev/workflows/Tests/badge.svg)](https://github.com/syntro-opensource/ssdev/actions?query=workflow%3ATests)

ssdev provides a Docker-based development environment for Silverstripe applications
and standalone Silverstripe modules. Use project mode for an application or module
mode to develop a module inside an automatically provisioned Silverstripe instance.

## 🧩 Prerequisites
ssdev requires Node.js ^20.19.0, ^22.12.0, or >=23. It works on most systems;
please also follow the prerequisite instructions for your OS:

* [macOS](docs/os/mac.md)
* [Windows](docs/os/windows.md)
* [Linux](docs/os/linux.md)

## 📦 Installation
You can run ssdev without installing it using npx:
```
npx ssdev --help
```
This works great for checking out ssdev or for issuing some commands, but
for productive development work, you should install it globally using:

```
npm install -g ssdev
```
after which you can simply use it by typing
```
ssdev --help
```

## 🚀 Usage

Run ssdev commands from the repository root. Project mode (the default) serves an
existing Silverstripe application. To work on a standalone module, add this minimal
configuration to its `package.json`:

```json
{
  "ssdev": {
    "mode": "module"
  }
}
```

Module mode provisions a separate Silverstripe instance in a Docker volume and
installs the current module through Composer. An optional `module-app` directory
can provide development-only classes, configuration, and templates. See the
[module development guide](docs/modules.md) for setup and isolation details.

If you want to experiment on a new project, have a look over at [`syntro/ssto`](https://github.com/syntro-opensource/silverstripe-ssto)
to get set up with a Silverstripe starter project.

In a directory containing a project, simply run
```
ssdev up
```
to bring up a server and database environment. To shut down the server after you
are finished, run
```
ssdev down
```
There is more to ssdev, but we go over all of it in the [docs](#-docs).

### Parallel worktrees and agents

Use agent mode when running multiple worktrees on the same machine. It works in
both project and module modes, assigns the web server and database available
ports on `127.0.0.1`, and uses a stable, separate Compose project and volumes
for each working directory. Fixed `ports-host` and `ports-db` settings and
service port overrides are replaced in agent mode. Agent mode requires Docker
Compose 2.24.4 or newer for the `!override` merge tag.

```sh
ssdev up --agent
BASE_URL=$(ssdev url)
ssdev ports
ssdev down
```

`ssdev up` also prints the web URL in regular mode. `ssdev url` prints only
the URL, and `ssdev ports` shows the actual published web and database
addresses in either mode. Subsequent commands such as `ssdev exec` and
`ssdev down` automatically select the running instance for the current
directory. Stop an instance with `ssdev down` before switching modes. Volumes
are retained across restarts unless you explicitly use `ssdev down --volumes`.
Regular mode keeps its existing project name, configured ports, and volumes.
When multiple TCP ports are published for the web service, the URL uses
container port 80 if available, otherwise the lowest published TCP target port.
Services without published ports are shown as `not published` by `ssdev ports`.
If the web service has no published TCP port, startup still succeeds, but
`ssdev url` cannot provide a direct URL.

## 📖 Docs
ssdev is a powerful tool and can be customized in various ways. Read here how
you can achieve any setup, mimicking a production environment as closely as possible.


#### Config Options
You can set all config options (`ssdev --help`) in a `package.json` file under the
`ssdev` key. This allows you to set per-project settings that actually transfer
to other developers. An example would be if you want to use a different PHP version:
```json
{
  "ssdev": {
    "image-host": "syntrocontainer/silverstripe-dev:8.0-apache-buster"
  }
}
```

#### Configure the Host Container
→ see [📚 in-depth docs about how to work with diffrent hosting setups](docs/hostcontainer.md).

#### Install Dependencies
→ see [📚 in-depth docs about composer dependencies](docs/composer.md).

#### Develop a Silverstripe Module
→ see [📚 the module development guide](docs/modules.md), including `ssdev update-module-deps`.

#### Executing Tests (PHPUnit, PHPStan, ...)
→ see [📚 in-depth docs about test execution](docs/testing.md).

#### Custom Services
→ see [📚 in-depth docs about custom service container](docs/services.md).


## ➕ More Infos
Check out the following for more informations:
* [Changelog](CHANGELOG.md)
* [Contributing guide](CONTRIBUTING.md)
* [License](LICENSE.md)
* [`syntro/ssto`](https://github.com/syntro-opensource/silverstripe-ssto)
