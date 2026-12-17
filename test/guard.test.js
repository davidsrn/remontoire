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

function bypassSetup() {
  const { wt, dir } = setup(LOCAL);
  return { wt, dir };
}

test('git commit --no-verify and -n are denied on any branch', () => {
  const { wt } = bypassSetup();
  for (const c of ['git commit --no-verify -m x', 'git commit -n -m x', 'git commit -nm x', 'git commit -m x -n', 'git -C . commit --no-verify -m x', 'git add . && git commit -am x -n']) {
    const r = run(wt, c);
    assert.ok(denied(r), c);
    assert.match(r.stdout, /must not be bypassed/, c);
  }
});

test('git push --no-verify is denied', () => {
  const { wt } = bypassSetup();
  assert.ok(denied(run(wt, 'git push --no-verify origin feat')));
  assert.ok(denied(run(wt, 'git push origin feat --no-verify')));
});

test('hook path overrides are denied', () => {
  const { wt } = bypassSetup();
  for (const c of [
    'git -c core.hooksPath=/dev/null commit -m x',
    'git -c "core.hooksPath=/dev/null" commit -m x',
    'git config core.hooksPath /dev/null',
    'git config --local core.hooksPath x',
    'git config --global core.hooksPath x',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git commit -m x',
  ]) assert.ok(denied(run(wt, c)), c);
});

test('bypass look-alikes are allowed', () => {
  const { wt } = bypassSetup();
  for (const c of ['git commit -m "use -n and --no-verify"', "git commit -m 'core.hooksPath'", 'git commit -m x', 'git push origin feat', 'git status -n', 'git config user.name x', 'git log -n 3', 'git commit -am x']) {
    assert.strictEqual(run(wt, c).stdout, '', c);
  }
});

test('bypass is allowed in a repo without config', () => {
  const { wt } = setup(undefined);
  assert.strictEqual(run(wt, 'git commit --no-verify -m x').stdout, '');
  assert.strictEqual(run(wt, 'git config core.hooksPath x').stdout, '');
});

test('a commit message mentioning config core.hooksPath is allowed', () => {
  const { wt } = bypassSetup();
  assert.strictEqual(run(wt, 'git commit -m "docs: config core.hooksPath"').stdout, '');
});

test('assignments, wrappers and git global options before the subcommand do not hide a bypass', () => {
  const { wt } = bypassSetup();
  for (const c of [
    'FOO=bar git commit --no-verify -m x',
    'A=1 B="two words" git commit -n -m x',
    'env FOO=bar git commit --no-verify -m x',
    'env -i git commit -n -m x',
    'command git commit --no-verify -m x',
    'time git push --no-verify',
    'git --git-dir=.git commit --no-verify -m x',
    'git --work-tree . commit -n -m x',
    'git -P commit -n -m x',
    'git --config-env=user.name=NAME commit -n -m x',
    'git --no-pager --no-optional-locks -c a.b=c -C . commit -n -m x',
    '/usr/bin/git commit --no-verify -m x',
    'git.exe commit --no-verify -m x',
  ]) assert.ok(denied(run(wt, c)), c);
});

test('abbreviated --no-verify is denied for commit and push', () => {
  const { wt } = bypassSetup();
  for (const c of ['git commit --no-veri -m x', 'git commit --no-verif -m x', 'git push --no-veri', 'git push --no-verif origin feat']) {
    assert.ok(denied(run(wt, c)), c);
  }
  for (const c of ['git commit --no-verbose -m x', 'git commit --verify -m x', 'git push --no-v']) {
    assert.strictEqual(run(wt, c).stdout, '', c);
  }
});

test('quoted separators and line continuations do not end the git command', () => {
  const { wt } = bypassSetup();
  for (const c of [
    'git commit -m "a; b" --no-verify',
    "git commit -m 'a && b' -n",
    'git commit -m "a | b" --no-verify',
    'git commit -m "line1\nline2" --no-verify',
    'git commit -m x \\\n  --no-verify',
    'git commit -m x \\\r\n  -n',
    'git push origin feat \\\n --no-verify',
  ]) assert.ok(denied(run(wt, c)), c);
});

test('short option clusters: n only counts before a value-taking option', () => {
  const { wt } = bypassSetup();
  for (const c of ['git commit -uno -m x', 'git commit -mnote', 'git commit -m note -a', 'git commit -Fnote', 'git commit -m -n']) {
    assert.strictEqual(run(wt, c).stdout, '', c);
  }
  for (const c of ['git commit -nm x', 'git commit -anm x', 'git commit -qn -m x']) {
    assert.ok(denied(run(wt, c)), c);
  }
});

test('other core.hooksPath overrides are denied', () => {
  const { wt } = bypassSetup();
  for (const c of [
    'git --config-env=core.hooksPath=HP commit -m x',
    'git --config-env core.hooksPath=HP commit -m x',
    'GIT_CONFIG_PARAMETERS="\'core.hooksPath=/dev/null\'" git commit -m x',
    'export GIT_CONFIG_PARAMETERS="\'core.hookspath=/dev/null\'"',
    '$env:GIT_CONFIG_KEY_0 = "core.hooksPath"',
    '$env:GIT_CONFIG_KEY_0="core.hooksPath"; git commit -m x',
    'GIT_CONFIG_KEY_0 = core.hooksPath git commit -m x',
    'git config set core.hooksPath x',
  ]) assert.ok(denied(run(wt, c)), c);
});

test('reading or restoring core.hooksPath is allowed', () => {
  const { wt } = bypassSetup();
  for (const c of [
    'git config --get core.hooksPath',
    'git config --get-all core.hooksPath',
    'git config --unset core.hooksPath',
    'git config --unset-all core.hooksPath',
    'git config --local --unset core.hooksPath',
    'git config --list',
    'git config -l',
    'git config core.hooksPath',
    'git config get core.hooksPath',
    'git config unset core.hooksPath',
  ]) assert.strictEqual(run(wt, c).stdout, '', c);
});

function runAs(tool, cwd, command) {
  return runHook('guard-protected-commit', { tool_name: tool, cwd, tool_input: { command } });
}

test('PowerShell: a trailing backslash does not escape the closing quote', () => {
  const { wt } = bypassSetup();
  const r = runAs('PowerShell', wt, 'cd "C:\\x\\"; git commit -n -m x');
  assert.ok(denied(r));
  assert.match(r.stdout, /must not be bypassed/);
});

test('PowerShell: a trailing backslash does not hide -a on a protected branch', () => {
  const { dir } = setup(LOCAL);
  write(dir, 'tracked.kt', 'k2\n');
  assert.ok(denied(runAs('PowerShell', dir, 'cd "C:\\x\\"; git commit -a -m x')));
});

test('PowerShell: a backtick-escaped quote stays inside the message', () => {
  const { wt } = bypassSetup();
  assert.strictEqual(runAs('PowerShell', wt, 'git commit -m "it`"s -n"').stdout, '');
});

test('PowerShell: doubled single quote stays inside the message', () => {
  const { wt } = bypassSetup();
  assert.strictEqual(runAs('PowerShell', wt, "git commit -m 'it''s -n'").stdout, '');
});

test('Bash keeps treating a backslash before a quote as an escape', () => {
  const { wt } = bypassSetup();
  assert.strictEqual(runAs('Bash', wt, 'cd "C:\\x\\"; git commit -n -m x').stdout, '');
});

test('every commit statement is checked against the protected branch', () => {
  const { dir, wt } = setup(LOCAL);
  write(dir, 'tracked.kt', 'k2\n');
  const r = run(dir, `git -C "${wt.replace(/\\/g, "/")}" commit -m x && git commit -a -m x`);
  assert.ok(denied(r));
  assert.match(r.stdout, /commit -a on main/);
});

test('timeout, exec, nice, nohup and sudo wrappers do not hide a bypass', () => {
  const { wt } = bypassSetup();
  for (const c of [
    'timeout 60 git commit -n -m x',
    'timeout -k 5 -s KILL 1m git push --no-verify',
    'timeout --signal=KILL --kill-after 5 --preserve-status 1m git commit -n -m x',
    'exec git commit --no-verify -m x',
    'exec -a name git commit -n -m x',
    'nice -n 10 git commit -n -m x',
    'nice -5 git commit -n -m x',
    'nohup git commit -n -m x',
    'sudo -u bob git commit -n -m x',
    'sudo --user bob git commit -n -m x',
    'sudo -E -- git commit -n -m x',
    'sudo timeout 30 nice git commit -n -m x',
  ]) assert.ok(denied(run(wt, c)), c);
});

test('timeout wrapper on a feature branch is allowed', () => {
  const { wt } = bypassSetup();
  assert.strictEqual(run(wt, 'timeout 60 git commit -m x').stdout, '');
});

test('python reading the script from stdin is denied', () => {
  const { wt } = bypassSetup();
  for (const c of ['python -', "python3 - <<'EOF'\nprint(1)\nEOF", 'cd x && python.exe -', 'ls; python3 -', 'cat f | python -', 'FOO=1 python3 -']) {
    const r = run(wt, c);
    assert.ok(denied(r), c);
    assert.match(r.stdout, /Do not run python on stdin/, c);
  }
});

test('python on stdin through a variable, substitution, ANSI-C quoting or options is denied', () => {
  const { wt } = bypassSetup();
  for (const c of [
    "$PY - <<'EOF'\nprint(1)\nEOF",
    "${PY} - <<'EOF'\nprint(1)\nEOF",
    "\"$PY\" -I - <<'P'\nprint(1)\nP",
    "\"$(source env.sh; echo $PY)\" -I - <<'P'\nprint(1)\nP",
    "$'\\x70'ython -",
    "$PY - <<'EOF' || python - <<'EOF2'\nprint(1)\nEOF\nprint(2)\nEOF2",
    'python3 -u -',
    'python -I -',
    '`which python` -',
    "$(source env.sh; echo $PY) -I - <<'P'\nprint(1)\nP",
    '`echo python` -',
    'FOO=1 "$PY" -u -',
    "echo \"<<X\"\npython - <<'EOF'\nprint(1)\nEOF",
    "echo '<<X'\n$PY -",
    'echo hi # <<EOF\n$PY -',
    'x=$((1<<n))\n$PY -',
    '[[ a<<b ]]\npython -\nb',
  ]) {
    const r = run(wt, c);
    assert.ok(denied(r), c);
    assert.match(r.stdout, /Do not run python on stdin/, c);
  }
});

test('python with a script, -m or -c is allowed', () => {
  const { wt } = bypassSetup();
  for (const c of ['python -m pytest', 'python -c "print(1)"', 'python script.py', 'python3 script.py -', 'echo "python -"', "echo 'python3 - x'", 'git commit -m "python -"', '$PY -m pytest', '$PY script.py -', '"$PY" -c "print(1)"', 'echo "$PY -"', 'cat -', 'git diff -', '$EDITOR file', 'python -m pytest -', 'python3 -c "print(1)" -', "cat <<'EOF'\n`npm test` - runs tests\nEOF", "gh pr create --body-file - <<'EOF'\n$HOME - note\nEOF", "cat <<-EOF\n\t$HOME -\n\tEOF", '$(which node) a.js; foo\n-x -']) {
    assert.strictEqual(run(wt, c).stdout, '', c);
  }
});

test('PowerShell: a variable followed by a bare dash is not python on stdin', () => {
  const { wt } = bypassSetup();
  assert.strictEqual(runAs('PowerShell', wt, '$x - 1').stdout, '');
});
