const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { installGitHook } = require('../lib/githook');

const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin');
const OWN_VERSION = require('../package.json').version;
const USAGE = JSON.stringify({ five_hour: { utilization: 10 }, seven_day: { utilization: 20 } });

function envFor(home, extra = {}) {
  return {
    HOME: home,
    USERPROFILE: home,
    PATH: BIN + path.delimiter + process.env.PATH,
    RMT_USAGE_JSON: USAGE,
    RMT_NO_KEYCHAIN: '1',
    COORD_DIR: '',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_AUTH_TOKEN: '',
    CLAUDE_CODE_USE_BEDROCK: '',
    CLAUDE_CODE_USE_VERTEX: '',
    CLAUDE_CODE_USE_FOUNDRY: '',
    RMT_SESSION_ID: '',
    CLAUDE_CODE_SESSION_ID: '',
    ANTIGRAVITY_CONVERSATION_ID: '',
    CLAUDE_CONFIG_DIR: '',
    RMT_ON_NOTIFY: '',
    RMT_ON_STOP: '',
    ...extra,
  };
}

function destOf(home) {
  return path.join(home, '.gemini', 'config', 'plugins', 'rmt');
}

function makeLink(target, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

function repoWith(cfg) {
  const repo = tmpRepo();
  installGitHook(repo);
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'local' }, ...cfg }));
  return repo;
}

test('agy install: fresh install copies runtime files as a real directory', () => {
  const home = tmpRoot();
  const r = runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  const dest = destOf(home);
  assert.ok(r.stdout.includes('installed rmt ' + OWN_VERSION + ' at ' + dest), r.stdout);
  const st = fs.lstatSync(dest);
  assert.ok(st.isDirectory() && !st.isSymbolicLink());
  for (const rel of ['plugin.json', 'hooks.json', 'package.json', 'hooks/broadcast-inbox.js', 'lib/cli.js', 'bin/rmt', 'skills/start/SKILL.md', 'assets/logo.svg']) {
    assert.ok(fs.existsSync(path.join(dest, rel)), 'missing runtime file: ' + rel);
  }
  for (const rel of ['.git', 'worktrees', 'node_modules', 'test', 'docs', '.coord', 'scripts', '.remontoire.json']) {
    assert.ok(!fs.existsSync(path.join(dest, rel)), 'unexpected non-runtime entry: ' + rel);
  }
  const leftovers = fs.readdirSync(path.dirname(dest)).filter((n) => n !== 'rmt');
  assert.deepStrictEqual(leftovers, []);
});

test('agy install: re-running refreshes the copy and drops stale files', () => {
  const home = tmpRoot();
  const dest = destOf(home);
  assert.strictEqual(runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) }).code, 0);
  fs.writeFileSync(path.join(dest, 'stale.txt'), 'old\n');
  const pj = path.join(dest, 'plugin.json');
  const parsed = JSON.parse(fs.readFileSync(pj, 'utf8'));
  parsed.version = '0.0.1';
  fs.writeFileSync(pj, JSON.stringify(parsed));

  const r = runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.ok(r.stdout.includes('installed rmt ' + OWN_VERSION), r.stdout);
  assert.ok(!fs.existsSync(path.join(dest, 'stale.txt')));
  assert.strictEqual(JSON.parse(fs.readFileSync(pj, 'utf8')).version, OWN_VERSION);
  const leftovers = fs.readdirSync(path.dirname(dest)).filter((n) => n !== 'rmt');
  assert.deepStrictEqual(leftovers, []);
});

test('agy install: replaces a link without touching its target', () => {
  const home = tmpRoot();
  const target = path.join(tmpRoot(), 'checkout');
  fs.mkdirSync(path.join(target, '.git'), { recursive: true });
  fs.writeFileSync(path.join(target, 'keep.txt'), 'safe\n');
  fs.writeFileSync(path.join(target, '.git', 'HEAD'), 'ref: refs/heads/develop\n');
  const dest = destOf(home);
  makeLink(target, dest);

  const r = runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.ok(r.stdout.includes('installed rmt ' + OWN_VERSION + ' at ' + dest + ' (replaced link)'), r.stdout);
  const st = fs.lstatSync(dest);
  assert.ok(st.isDirectory() && !st.isSymbolicLink());
  assert.ok(fs.existsSync(path.join(dest, 'plugin.json')));
  assert.ok(!fs.existsSync(path.join(dest, 'keep.txt')));
  assert.ok(!fs.existsSync(path.join(dest, '.git')));
  assert.strictEqual(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'safe\n');
  assert.strictEqual(fs.readFileSync(path.join(target, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/develop\n');
});

test('agy install: replaces a dangling link cleanly', () => {
  const home = tmpRoot();
  const target = path.join(tmpRoot(), 'gone');
  fs.mkdirSync(target, { recursive: true });
  const dest = destOf(home);
  makeLink(target, dest);
  fs.rmSync(target, { recursive: true, force: true });

  const r = runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  const st = fs.lstatSync(dest);
  assert.ok(st.isDirectory() && !st.isSymbolicLink());
  assert.ok(fs.existsSync(path.join(dest, 'hooks.json')));
});

test('agy CLI usage errors exit 2', () => {
  const home = tmpRoot();
  for (const args of [['agy'], ['agy', 'foo'], ['agy', 'install', 'extra']]) {
    const r = runRmt(args, { cwd: tmpRoot(), env: envFor(home) });
    assert.strictEqual(r.code, 2, args.join(' '));
    assert.match(r.stderr, /Usage: rmt agy install/);
  }
});

test('doctor fails when antigravity plugin is a link', () => {
  const home = tmpRoot();
  const target = path.join(tmpRoot(), 'checkout');
  fs.mkdirSync(target, { recursive: true });
  makeLink(target, destOf(home));
  const repo = repoWith({ host: 'antigravity' });

  const r = runRmt(['doctor'], { cwd: repo, env: envFor(home) });
  assert.strictEqual(r.code, 1, r.stdout);
  assert.match(r.stdout, /^FAIL antigravity plugin: Antigravity skips hooks behind a link; run rmt agy install$/m);
});

test('doctor fails when antigravity plugin version differs from rmt', () => {
  const home = tmpRoot();
  assert.strictEqual(runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) }).code, 0);
  const pj = path.join(destOf(home), 'plugin.json');
  const parsed = JSON.parse(fs.readFileSync(pj, 'utf8'));
  parsed.version = '0.0.1';
  fs.writeFileSync(pj, JSON.stringify(parsed));
  const repo = repoWith({ host: 'antigravity' });

  const r = runRmt(['doctor'], { cwd: repo, env: envFor(home) });
  assert.strictEqual(r.code, 1, r.stdout);
  assert.strictEqual(r.stdout.includes('FAIL antigravity plugin: installed 0.0.1, rmt ' + OWN_VERSION + '; run rmt agy install'), true, r.stdout);
});

test('doctor passes when antigravity plugin is a matching real folder', () => {
  const home = tmpRoot();
  assert.strictEqual(runRmt(['agy', 'install'], { cwd: tmpRoot(), env: envFor(home) }).code, 0);
  const repo = repoWith({ host: 'antigravity' });

  const r = runRmt(['doctor'], { cwd: repo, env: envFor(home) });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.ok(r.stdout.includes('OK   antigravity plugin: ' + OWN_VERSION), r.stdout);
});

test('doctor skips antigravity plugin check when antigravity is not in hosts', () => {
  for (const cfg of [{ hosts: ['claude'] }, { host: 'claude' }]) {
    const home = tmpRoot();
    const target = path.join(tmpRoot(), 'checkout');
    fs.mkdirSync(target, { recursive: true });
    makeLink(target, destOf(home));
    const repo = repoWith(cfg);

    const r = runRmt(['doctor'], { cwd: repo, env: envFor(home) });
    assert.strictEqual(r.code, 0, r.stdout);
    assert.doesNotMatch(r.stdout, /antigravity plugin:/);
  }
});
