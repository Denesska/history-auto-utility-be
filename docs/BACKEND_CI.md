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

## Release readiness

`GET /api/health/ready` is public and uncached. It returns HTTP 200 with
`{"status":"ok"}` only after a read-only `SELECT 1` succeeds; database errors
return HTTP 503 with `{"status":"unavailable"}`. It does not expose database
configuration, schema, user data or driver errors. Use a short client timeout
and bounded retries; a timeout or non-200 is a failed readiness check.

Check readiness on the intended backend instance and separately compare
`GET /api/version` with the expected release version. A successful readiness
probe proves connectivity, not migration correctness, app-version policy or
scheduler state. Keep the existing app-update endpoints separate.

Avoid launching a second full backend instance against production merely to
probe readiness: the application enables its scheduled jobs on startup. A
release must avoid simultaneously running old and new scheduler-enabled
instances unless scheduler ownership has an explicit, validated singleton
mechanism. This change does not alter scheduler or deployment behavior.
