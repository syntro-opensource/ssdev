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
- `docker/**/*.test.js` covers Compose generation, instance discovery, agent naming, locking, and command proxying.
- Tests use temporary directories and fake Docker executables where isolation is needed.
- The deterministic real Docker scenario in `docker/agent.integration.test.js` starts a module-mode agent, runs successful and failing non-root dependency updates, and checks the shared dependency/autoloader and managed development-app link. Run it explicitly with `SSDEV_DOCKER_INTEGRATION=1 npx jest docker/agent.integration.test.js --runInBand -t 'real Docker updates module dependencies as the non-root agent'`.

When changing behavior, update the relevant user documentation in `docs/developer/` and these agent notes when the implementation flow changes.
