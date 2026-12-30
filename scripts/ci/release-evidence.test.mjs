import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidence } from './release-evidence.mjs';

const helper = fileURLToPath(new URL('./release-evidence.mjs', import.meta.url));
const repo = 'example/hau';
const workflow = '.github/workflows/backend-ci.yml';
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'hau-evidence-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(cwd, 'package.json'), '{"version":"0.6.6"}\n');
  git('add', 'package.json'); git('commit', '-m', 'root');
  git('switch', '-c', 'release');
  writeFileSync(join(cwd, 'package.json'), '{"version":"0.6.7"}\n');
  git('add', 'package.json'); git('commit', '-m', 'release');
  const head = git('rev-parse', 'HEAD');
  git('switch', 'main');
  writeFileSync(join(cwd, 'base.txt'), 'base branch update');
  git('add', 'base.txt'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('merge', '--no-ff', 'release', '-m', 'synthetic PR merge');
  const checkout = git('rev-parse', 'HEAD');
  const env = {
    GITHUB_REPOSITORY: repo, GITHUB_WORKFLOW_REF: `${repo}/${workflow}@refs/pull/42/merge`,
    GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: checkout,
    GITHUB_REF: 'refs/pull/42/merge', GITHUB_EVENT_NAME: 'pull_request',
  };
  const event = {
    number: 42, repository: { full_name: repo },
    pull_request: { number: 42, base: { sha: base, ref: 'main', repo: { full_name: repo } }, head: { sha: head } },
    private_fixture_marker: 'must never be included',
  };
  return { cwd, git, env, event, workflowPath: workflow, head, base, checkout };
}

test('PR evidence binds the exact merge commit, ordered parents, tree and committed version', (t) => {
  const f = fixture(t);
  assert.deepEqual(evidence(f), {
    schema_version: 1, repository: repo, workflow_path: workflow, event: 'pull_request',
    run_id: '12345', run_attempt: '2', pr_number: 42, base_sha: f.base, head_sha: f.head,
    checkout_sha: f.checkout, tree_sha: f.git('rev-parse', 'HEAD^{tree}'), package_version: '0.6.7',
  });
  assert.notEqual(f.checkout, f.head);
  assert.notEqual(f.git('rev-parse', 'HEAD^{tree}'), f.git('rev-parse', `${f.head}^{tree}`));
});

test('main push evidence binds actual final commit and tree, with null PR fields', (t) => {
  const f = fixture(t);
  f.env.GITHUB_EVENT_NAME = 'push'; f.env.GITHUB_REF = 'refs/heads/main';
  f.env.GITHUB_WORKFLOW_REF = `${repo}/${workflow}@refs/heads/main`;
  f.event = { repository: { full_name: repo }, ref: 'refs/heads/main', after: f.checkout, deleted: false };
  const result = evidence(f);
  assert.equal(result.event, 'push'); assert.equal(result.checkout_sha, f.checkout);
  assert.equal(result.tree_sha, f.git('rev-parse', 'HEAD^{tree}'));
  assert.equal(result.pr_number, null); assert.equal(result.base_sha, null); assert.equal(result.head_sha, null);
  f.event.after = f.head; assert.throws(() => evidence(f), /Push event/);
});

test('refuses incorrect checkout, moved base, swapped parents, wrong head and non-merge', (t) => {
  const f = fixture(t);
  f.env.GITHUB_SHA = f.head; assert.throws(() => evidence(f), /Checked out SHA/); f.env.GITHUB_SHA = f.checkout;
  f.event.pull_request.base.sha = f.head; f.event.pull_request.head.sha = f.base;
  assert.throws(() => evidence(f), /Merge parents/);
  f.event.pull_request.base.sha = f.base; f.event.pull_request.head.sha = f.checkout;
  assert.throws(() => evidence(f), /Merge parents/); f.event.pull_request.head.sha = f.head;
  f.event.pull_request.base.sha = f.checkout; assert.throws(() => evidence(f), /Merge parents/);
  f.event.pull_request.base.sha = f.base;
  f.git('checkout', '--detach', f.head); f.env.GITHUB_SHA = f.head;
  assert.throws(() => evidence(f), /Merge parents/);
});

test('refuses wrong repo, workflow, ref, run identity and unsupported events', (t) => {
  const f = fixture(t);
  f.event.repository.full_name = 'other/repository'; assert.throws(() => evidence(f), /repository mismatch/); f.event.repository.full_name = repo;
  f.env.GITHUB_WORKFLOW_REF = `${repo}/.github/workflows/untrusted.yml@refs/pull/42/merge`; assert.throws(() => evidence(f), /Workflow ref/);
  f.env.GITHUB_WORKFLOW_REF = `${repo}/${workflow}@refs/pull/42/merge`;
  f.env.GITHUB_REF = 'refs/heads/main'; assert.throws(() => evidence(f), /PR merge checkout/); f.env.GITHUB_REF = 'refs/pull/42/merge';
  f.env.GITHUB_RUN_ATTEMPT = '0'; assert.throws(() => evidence(f), /run identity/); f.env.GITHUB_RUN_ATTEMPT = '2';
  f.env.GITHUB_EVENT_NAME = 'workflow_dispatch'; assert.throws(() => evidence(f), /Unsupported/);
});

test('CLI writes only allowlisted JSON and fails closed on tampering or pre-existing output', (t) => {
  const f = fixture(t);
  const eventPath = join(f.cwd, 'event.json'); const output = join(f.cwd, 'evidence.json');
  writeFileSync(eventPath, JSON.stringify(f.event));
  const run = () => execFileSync(process.execPath, [helper, workflow, output], {
    cwd: f.cwd, env: { ...process.env, ...f.env, GITHUB_EVENT_PATH: eventPath }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  f.env.GITHUB_SHA = f.head; assert.throws(run); assert.equal(existsSync(output), false); f.env.GITHUB_SHA = f.checkout;
  run(); const original = readFileSync(output, 'utf8'); assert.deepEqual(JSON.parse(original), evidence(f));
  assert.ok(!original.includes('private_fixture_marker')); assert.ok(!original.includes('must never be included'));
  assert.throws(run); assert.equal(readFileSync(output, 'utf8'), original);
});
