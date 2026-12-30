import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const requireThat = (condition, message) => {
  if (!condition) throw new Error(message);
};
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const decimal = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

export function evidence({ cwd, env, event, workflowPath }) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const repository = env.GITHUB_REPOSITORY;
  requireThat(typeof repository === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), 'Invalid repository');
  requireThat(event.repository?.full_name === repository, 'Event repository mismatch');
  requireThat(/^\.github\/workflows\/[a-z0-9-]+\.yml$/.test(workflowPath), 'Invalid workflow path');
  requireThat(env.GITHUB_WORKFLOW_REF?.startsWith(`${repository}/${workflowPath}@refs/`), 'Workflow ref mismatch');
  requireThat(decimal(env.GITHUB_RUN_ID) && decimal(env.GITHUB_RUN_ATTEMPT), 'Invalid run identity');
  const checkout = git('rev-parse', 'HEAD');
  requireThat(sha(checkout) && sha(env.GITHUB_SHA) && checkout === env.GITHUB_SHA, 'Checked out SHA does not match GITHUB_SHA');
  const tree = git('rev-parse', 'HEAD^{tree}');
  requireThat(sha(tree), 'Invalid checked out tree');
  let prNumber = null;
  let base = null;
  let head = null;
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    prNumber = event.number;
    base = event.pull_request?.base?.sha;
    head = event.pull_request?.head?.sha;
    requireThat(Number.isSafeInteger(prNumber) && prNumber > 0 && event.pull_request?.number === prNumber, 'Invalid PR number');
    requireThat(env.GITHUB_REF === `refs/pull/${prNumber}/merge`, 'Not a PR merge checkout');
    requireThat(event.pull_request?.base?.repo?.full_name === repository && ['develop', 'main'].includes(event.pull_request?.base?.ref), 'Invalid PR base');
    requireThat(sha(base) && sha(head) && base !== head, 'Invalid PR base or head SHA');
    const parents = git('show', '-s', '--format=%P', 'HEAD').split(' ');
    requireThat(parents.length === 2 && parents[0] === base && parents[1] === head, 'Merge parents do not match event base and head');
  } else if (env.GITHUB_EVENT_NAME === 'push') {
    requireThat(env.GITHUB_REF === 'refs/heads/main' && event.ref === env.GITHUB_REF, 'Not a main push');
    requireThat(event.after === checkout && !event.deleted, 'Push event does not match checkout');
  } else {
    throw new Error('Unsupported evidence event');
  }
  const version = JSON.parse(git('show', 'HEAD:package.json')).version;
  requireThat(typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) && version.length <= 100, 'Invalid package version');
  return {
    schema_version: 1,
    repository,
    workflow_path: workflowPath,
    event: env.GITHUB_EVENT_NAME,
    run_id: env.GITHUB_RUN_ID,
    run_attempt: env.GITHUB_RUN_ATTEMPT,
    pr_number: prNumber,
    base_sha: base,
    head_sha: head,
    checkout_sha: checkout,
    tree_sha: tree,
    package_version: version,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , workflowPath, output] = process.argv;
    requireThat(workflowPath && output && process.env.GITHUB_EVENT_PATH, 'Missing evidence inputs');
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const result = evidence({ cwd: process.cwd(), env: process.env, event, workflowPath });
    // Exclusive create: never overwrite previous or pre-populated evidence.
    writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
  } catch {
    // Do not log event payload, arbitrary driver errors or paths.
    console.error('CI evidence validation failed; no trusted evidence was produced.');
    process.exitCode = 1;
  }
}
