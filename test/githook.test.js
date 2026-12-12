const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { tmpRepo } = require('./helpers');
const { MARKER, hookScript, gitHookState, installGitHook } = require('../lib/githook');

const BIN = path.join(__dirname, '..', 'bin');
const CONFIG = { version: 1, git: { protected: ['main'], allowOnProtected: ['docs/**'], releaseFiles: [] } };

test('installs when missing and leaves ours alone', () => {
  const dir = tmpRepo();
  const first = installGitHook(dir);
  assert.strictEqual(first.state, 'installed');
  const body = fs.readFileSync(first.path, 'utf8');
  assert.ok(body.startsWith('#!/bin/sh'));
  assert.ok(body.includes(MARKER));
  assert.ok(!body.includes('\r'));
  assert.strictEqual(body, '#!/bin/sh\n' + MARKER + '\ncommand -v rmt >/dev/null 2>&1 || exit 0\nrmt --version >/dev/null 2>&1 || { echo "rmt guard skipped: rmt is on PATH but does not run (reinstall: npm install -g remontoire)" >&2; exit 0; }\nrmt guard-commit --msg-file "$1"\n[ $? -ne 2 ] || exit 1\nexit 0\n');
  const second = installGitHook(dir);
  assert.strictEqual(second.state, 'ours');
  assert.strictEqual(fs.readFileSync(first.path, 'utf8'), body);
});

test('leaves a foreign hook untouched', () => {
  const dir = tmpRepo();
  const p = gitHookState(dir).path;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, '#!/bin/sh\necho hi\n');
  const r = installGitHook(dir);
  assert.strictEqual(r.state, 'foreign');
  assert.strictEqual(r.line, 'rmt guard-commit --msg-file "$1"; [ $? -ne 2 ] || exit 1');
  assert.strictEqual(fs.readFileSync(p, 'utf8'), '#!/bin/sh\necho hi\n');
});

test('honours core.hooksPath', () => {
  const dir = tmpRepo();
  execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' });
  const s = gitHookState(dir);
  assert.strictEqual(path.resolve(s.path), path.resolve(dir, '.githooks', 'commit-msg'));
});

test('uses the common hooks dir in a linked worktree', () => {
  const dir = tmpRepo();
  const wt = path.join(path.dirname(dir), 'wt');
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', wt, '-b', 'feat'], { stdio: 'ignore' });
  const s = gitHookState(wt);
  assert.strictEqual(fs.realpathSync.native(path.dirname(s.path)), fs.realpathSync.native(path.join(dir, '.git', 'hooks')));
});

const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0;

test('hook blocks a commit on main only when rmt is on PATH', { skip: !hasSh }, () => {
  const dir = tmpRepo();
  fs.writeFileSync(path.join(dir, '.remontoire.json'), JSON.stringify(CONFIG));
  installGitHook(dir);
  fs.writeFileSync(path.join(dir, 'a.js'), 'x\n');
  execFileSync('git', ['-C', dir, 'add', 'a.js'], { stdio: 'ignore' });
  const commit = (PATH) => spawnSync('git', ['-C', dir, 'commit', '-m', 'feat: a'], { encoding: 'utf8', env: { ...process.env, PATH } });
  const sep = path.delimiter;
  const clean = process.env.PATH.split(sep).filter((d) => !['rmt', 'rmt.cmd', 'rmt.exe', 'rmt.bat'].some((n) => fs.existsSync(path.join(d, n)))).join(sep);
  const withRmt = commit(BIN + sep + process.env.PATH);
  const without = commit(clean);
  assert.notStrictEqual(withRmt.status, 0);
  assert.match(withRmt.stderr, /Disallowed files: a\.js/);
  assert.strictEqual(without.status, 0);
});

test('hook fails open unless rmt exits 2', { skip: !hasSh }, () => {
  const dir = tmpRepo();
  installGitHook(dir);
  const bin = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fakermt-'));
  const commitWith = (code, n) => {
    fs.writeFileSync(path.join(bin, 'rmt'), '#!/bin/sh\n[ "$1" = --version ] && exit 0\nexit ' + code + '\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'f' + n + '.txt'), 'x\n');
    execFileSync('git', ['-C', dir, 'add', 'f' + n + '.txt'], { stdio: 'ignore' });
    return spawnSync('git', ['-C', dir, 'commit', '-m', 'feat: f' + n], { encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } });
  };
  assert.strictEqual(commitWith(3, 1).status, 0);
  assert.strictEqual(commitWith(127, 2).status, 0);
  assert.strictEqual(commitWith(1, 4).status, 0);
  assert.notStrictEqual(commitWith(2, 3).status, 0);
});

test('rewrites a stale hook of ours and leaves a current one alone', () => {
  const dir = tmpRepo();
  const p = installGitHook(dir).path;
  fs.writeFileSync(p, '#!/bin/sh\n' + MARKER + '\ncommand -v rmt >/dev/null 2>&1 || exit 0\nrmt guard-commit --msg-file "$1"\n[ $? -ne 2 ] || exit 1\nexit 0\n');
  const r = installGitHook(dir);
  assert.strictEqual(r.state, 'updated');
  assert.strictEqual(fs.readFileSync(p, 'utf8'), hookScript());
  assert.strictEqual(installGitHook(dir).state, 'ours');
  fs.writeFileSync(p, hookScript().replace(/\n/g, '\r\n'));
  assert.strictEqual(installGitHook(dir).state, 'ours');
});

test('hookScript probes rmt --version and prints one skip line', () => {
  const body = hookScript();
  assert.ok(body.includes('rmt --version >/dev/null 2>&1'));
  assert.ok(body.includes('rmt guard skipped: rmt is on PATH but does not run (reinstall: npm install -g remontoire)'));
});

test('hook skips with one stderr line when rmt is on PATH but does not run', { skip: !hasSh }, () => {
  const dir = tmpRepo();
  installGitHook(dir);
  const bin = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fakermt-'));
  fs.writeFileSync(path.join(bin, 'rmt'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const msg = path.join(dir, 'msg.txt');
  fs.writeFileSync(msg, 'feat: x\n');
  const r = spawnSync('sh', [gitHookState(dir).path, msg], { encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stderr, 'rmt guard skipped: rmt is on PATH but does not run (reinstall: npm install -g remontoire)\n');
});
