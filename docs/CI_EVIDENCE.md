# Source validation evidence

The regular CI source-check job writes and uploads one `ci-evidence.json` only
after all mandatory source checks succeed on a pull request or a main push.
Manual dispatch does not issue release evidence. The deterministic artifact name
is `hau-ci-evidence-<run_id>-<run_attempt>`; it is retained for seven days.

Schema v1 fields:

- `schema_version`: `1`.
- `repository`, `workflow_path`, `event`: GitHub repository, workflow file,
  `pull_request` or `push`.
- `run_id`, `run_attempt`: decimal strings from the GitHub runner environment.
- `pr_number`: integer for PR, null for push.
- `base_sha`, `head_sha`: exact event PR base and head commit IDs; null for push.
- `checkout_sha`, `tree_sha`: actual checked-out commit and Git tree IDs.
- `package_version`: version in the committed `package.json`.

The helper refuses a mismatch between the checkout and `GITHUB_SHA`, a wrong
repository/workflow/ref, an unexpected event, or a PR synthetic merge commit
whose two ordered parents differ from the event base and head. A main push must
match the event's `after` commit. It never writes raw event data, credentials,
configurations or application artifacts. Upload failure fails the source job.

A release coordinator must obtain the artifact from the expected repository,
workflow, successful required source job and specific run ID/attempt via the
GitHub API, then verify every field against independently pinned values. Check
that the latest PR base/head still match; a successful earlier merge tree is
not proof of a later PR update. For a merge into main, compare the actual final
main tree against the verified PR tree and wait for evidence of the final main
commit. Check independent required statuses separately (e.g. GitGuardian). A CI
artifact is not a signature or substitute for trusted workflow/helper changes,
branch rules, and verification of its origin. Never accept evidence from an
untrusted workflow or mismatched run attempt.

Local fixture tests (no account access or network required):

```sh
node --test scripts/ci/release-evidence.test.mjs
```
