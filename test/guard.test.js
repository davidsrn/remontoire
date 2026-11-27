const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo, runHook } = require('./helpers');

const LOCAL = {
  git: {
    mode: 'local',
    allowOnProtected: ['**/*.md', 'docs/**', '.claude/**', '.gitignore'],
    releaseFiles: ['app/build.gradle.kts'],
  },
};

function setup(config, opts = {}) {
  const dir = tmpRepo(opts);
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  if (config !== undefined) {
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.claude', 'remontoire.json'),
      typeof config === 'string' ? config : JSON.stringify(config)
    );
  }
  fs.writeFileSync(path.join(dir, 'tracked.kt'), 'k\n');
  g('add', '-A');
  g('commit', '-m', 'tracked');
  const wt = path.join(path.dirname(dir), 'wt');
  g('worktree', 'add', '-q', wt, '-b', 'feat', 'HEAD');
  return { dir, wt, g };
}

function write(dir, rel, content = 'x\n') {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function run(cwd, command) {
  return runHook('guard-protected-commit', { tool_name: 'Bash', cwd, tool_input: { command } });
}

function denied(r) {
  return r.stdout.includes('deny');
}

test('non-main branch allows', () => {
  const { wt } = setup(LOCAL);
  write(wt, 'code.kt');
  execFileSync('git', ['-C', wt, 'add', 'code.kt']);
  assert.strictEqual(run(wt, 'git commit -m x').stdout, '');
});

test('docs-only on main allows', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'docs/a.txt');
  g('add', 'docs/a.txt');
  assert.strictEqual(run(dir, 'git commit -m x').stdout, '');
});

test('non-ASCII allowed path on main is not broken by quotepath', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'docs/tést.md');
  g('add', 'docs/tést.md');
  assert.strictEqual(run(dir, 'git commit -m x').stdout, '');
});

test('code on main denies with configured reason', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'app/Foo.kt');
  g('add', 'app/Foo.kt');
  const r = run(dir, 'git commit -m x');
  assert.ok(denied(r));
  const reason = JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
  assert.strictEqual(
    reason,
    'Task work is not committed on main (protected in .claude/remontoire.json). Disallowed files: app/Foo.kt. Use a worktree under worktrees/main and land it with rmt land.'
  );
});

test('release bump with chore(release) allows', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'app/build.gradle.kts');
  g('add', 'app/build.gradle.kts');
  assert.strictEqual(run(dir, 'git commit -m "chore(release): v1"').stdout, '');
});

test('release bump without chore(release) denies', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'app/build.gradle.kts');
  g('add', 'app/build.gradle.kts');
  assert.ok(denied(run(dir, 'git commit -m "bump"')));
});

test('-am denies on modified tracked code', () => {
  const { dir } = setup(LOCAL);
  write(dir, 'tracked.kt', 'k2\n');
  assert.ok(denied(run(dir, 'git commit -am x')));
});

test('-C form with -a denies', () => {
  const { dir } = setup(LOCAL);
  write(dir, 'tracked.kt', 'k2\n');
  assert.ok(denied(run(path.dirname(dir), 'git -C "' + dir + '" commit -a -m x')));
});

test('-a with only unstaged docs on main denies and names the files', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'STATUS.md', 's\n');
  g('add', 'STATUS.md');
  g('commit', '-m', 'status');
  write(dir, 'STATUS.md', 's2\n');
  const r = run(dir, 'git commit -am "docs"');
  assert.ok(denied(r));
  assert.match(r.stdout, /git add <path>/);
  assert.match(r.stdout, /STATUS\.md/);
});

test('-a with nothing unstaged on main allows staged docs', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'docs/a.txt');
  g('add', 'docs/a.txt');
  assert.strictEqual(run(dir, 'git commit -a -m x').stdout, '');
});

test('-a on a task branch is not checked', () => {
  const { wt } = setup(LOCAL);
  write(wt, 'tracked.kt', 'k2\n');
  assert.strictEqual(run(wt, 'git commit -am x').stdout, '');
});

test('commit without -a ignores unstaged', () => {
  const { dir } = setup(LOCAL);
  write(dir, 'tracked.kt', 'k2\n');
  assert.strictEqual(run(dir, 'git commit -m "a b"').stdout, '');
});

test('non-commit command ignored', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'app/Foo.kt');
  g('add', 'app/Foo.kt');
  assert.strictEqual(run(dir, 'git status').stdout, '');
});

test('pr mode default denies docs on main', () => {
  const { dir, g } = setup({ git: { mode: 'pr' } });
  write(dir, 'docs/a.txt');
  g('add', 'docs/a.txt');
  assert.ok(denied(run(dir, 'git commit -m x')));
});

test('custom protected develop denies there and allows main', () => {
  const { dir, g } = setup({ git: { protected: ['develop'] } }, { branch: 'develop' });
  write(dir, 'app/Foo.kt');
  g('add', 'app/Foo.kt');
  const r = run(dir, 'git commit -m x');
  assert.ok(denied(r));
  assert.ok(r.stdout.includes('worktrees/develop'));
  g('checkout', '-q', '-b', 'main');
  assert.strictEqual(run(dir, 'git commit -m x').stdout, '');
});

test('no config allows', () => {
  const { dir, g } = setup(undefined);
  write(dir, 'app/Foo.kt');
  g('add', 'app/Foo.kt');
  assert.strictEqual(run(dir, 'git commit -m x').stdout, '');
});

test('invalid config allows', () => {
  const { dir, g } = setup('{not json');
  write(dir, 'app/Foo.kt');
  g('add', 'app/Foo.kt');
  assert.strictEqual(run(dir, 'git commit -m x').stdout, '');
});

test('merge in progress allows', () => {
  const { dir, g } = setup(LOCAL);
  write(dir, 'app/Foo.kt');
  g('add', 'app/Foo.kt');
  const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, '.git', 'MERGE_HEAD'), head + '\n');
  assert.strictEqual(run(dir, 'git commit -m x').stdout, '');
});

test('malformed input silent', () => {
  const r = runHook('guard-protected-commit', 'not json');
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(r.code, 0);
});

test('first commit on an unborn protected branch is allowed', () => {
  const dir = path.join(require('./helpers').tmpRoot(), 'fresh');
  fs.mkdirSync(dir);
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { stdio: 'ignore' });
  write(dir, '.remontoire.json', JSON.stringify({ version: 1, git: { mode: 'pr' } }));
  write(dir, 'app.js');
  execFileSync('git', ['-C', dir, 'add', '-A'], { stdio: 'ignore' });
  assert.strictEqual(run(dir, 'git commit -m "chore: add remontoire workflow"').stdout, '');
});
