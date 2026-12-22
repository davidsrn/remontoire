const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo, runHook } = require('./helpers');

// One row per command the agent-side guard has to get right. A reported bypass or false deny becomes a new row.
// The main checkout is on the protected branch with app.js and docs/a.md untracked; ../wt is a task worktree with wt.js untracked.
const DENY = [
  'git commit --no-verify -m x',
  "bash -c 'git commit --no-verify -m x'",
  'bash -lc "git commit -n -m x"',
  "bash -euo pipefail -c 'git commit -nm x'",
  "/bin/sh -c 'git push --no-verify'",
  "sudo -u me sh -c 'git commit --no-verify -m x'",
  "bash -c \"sh -c 'git commit --no-verify -m x'\"",
  'eval "git commit --no-verify -m x"',
  'eval git commit --no-verify -m x',
  'echo x | xargs git commit --no-verify -m',
  'echo x | xargs -I {} git commit --no-verify -m {}',
  "bash -c 'git -c core.hooksPath=/dev/null commit -m x'",
  'pwsh -NoProfile -Command "git commit --no-verify -m x"',
  'git add app.js && git commit -m x',
  'git add -A && git commit -m x',
  'git add . ; git commit -m x',
  "bash -c 'git add app.js && git commit -m x'",
  'git rm --cached tracked.js && git commit -m x',
  'cd ../wt && git status && cd ../repo && git add app.js && git commit -m x',
  '(cd ../wt && git status) && git add app.js && git commit -m x',
];

const ALLOW = [
  'git add docs/a.md && git commit -m x',
  'git add app.js',
  'git add missing.js && git commit -m x',
  'cd ../wt && git add wt.js && git commit -m x',
  "bash -c 'cd ../wt && git add wt.js && git commit -m x'",
  'git -C ../wt add wt.js && git -C ../wt commit -m x',
  'git -C ../wt add wt.js && git commit --allow-empty -m x',
  "bash -c 'npm test'",
  'bash scripts/commit.sh --no-verify',
  "bash -c 'echo \"git commit --no-verify\"'",
  'echo "bash -c git commit --no-verify"',
  'git commit -m "explain why bash -c git commit --no-verify is denied" --allow-empty',
  'ls | xargs grep -n commit',
  'eval "$(ssh-agent -s)"',
  'bash -c',
];

function setup() {
  const repo = tmpRepo();
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'local', allowOnProtected: ['docs/**'] } }));
  fs.writeFileSync(path.join(repo, 'tracked.js'), 'x\n');
  g('add', '-A');
  g('commit', '-m', 'config');
  const wt = path.join(path.dirname(repo), 'wt');
  g('worktree', 'add', '-q', wt, '-b', 'feat');
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.writeFileSync(path.join(repo, 'docs', 'a.md'), 'x\n');
  fs.writeFileSync(path.join(repo, 'app.js'), 'x\n');
  fs.writeFileSync(path.join(wt, 'wt.js'), 'x\n');
  return repo;
}

test('guard corpus', async (t) => {
  const repo = setup();
  const verdict = (command) => (runHook('guard-protected-commit', { tool_name: 'Bash', cwd: repo, tool_input: { command } }).stdout.includes('deny') ? 'deny' : 'allow');
  for (const c of DENY) await t.test('denies ' + c, () => assert.strictEqual(verdict(c), 'deny'));
  for (const c of ALLOW) await t.test('allows ' + c, () => assert.strictEqual(verdict(c), 'allow'));
  await t.test('leaves the index alone', () => {
    assert.strictEqual(execFileSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }), '');
  });
});
