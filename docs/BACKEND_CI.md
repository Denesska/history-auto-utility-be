# Backend CI

The independent Backend CI workflow validates pull requests into `develop` and
`main` on a GitHub-hosted Ubuntu runner. It never deploys, publishes artifacts,
uses production credentials, or connects to a real database; the configured
Prisma URL is intentionally a nonfunctional loopback endpoint. The standard
Jest suite uses mocked integrations. No migration, database push, or
application startup runs here.

Run the same validation on a clean checkout with Node 22.23.3 (matching the currently deployed runtime):

```sh
export CI=true NODE_ENV=test TZ=UTC
export DATABASE_URL='postgresql://ci:ci@127.0.0.1:1/hau_ci?schema=public'
unset ENV_FILE
npm ci
npx --no-install prisma validate
npx --no-install prisma generate
npm run lint:ci
npm test -- --ci --runInBand
npm run build
```

Unlike the interactive `npm run lint` script, `lint:ci` never fixes files and
fails on any error or warning. The workflow reports the unit tests and build
even if lint fails, but a failed check always blocks the job. The existing
optional real-file BMW parser diagnostic requires a separately supplied
`BMW_SAMPLE`; CI does not contain a customer spreadsheet, and the synthetic
parser tests still run. All standard Jest suites are included.

Sharp CJS imports keep six explicitly documented line-scoped lint exceptions
for the callable CommonJS exports and ambient declaration. Changing these to
namespace imports fails TypeScript type checking under the project's intentional
`esModuleInterop: false` setting; the configuration and all other lint rules
remain strict.

Before making this check required on a protected branch, verify its hosted
run, address any pre-existing lint debt, and configure the branch protection
or ruleset. This is intentionally separate from deployment, DB migration,
backup, and service-account provisioning.
