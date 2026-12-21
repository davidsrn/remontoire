const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { tmpRepo } = require('./helpers');

const CONFIG = { version: 1, git: { protected: ['main'], allowOnProtected: ['docs/**'], releaseFiles: ['package.json'] } };

function setup(config = CONFIG, opts = {}) {
  const dir = tmpRepo(opts);
  if (config) fs.writeFileSync(path.join(dir, '.remontoire.json'), JSON.stringify(config));
  return dir;
}

function stage(dir, file) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), 'x\n');
  execFileSync('git', ['-C', dir, 'add', file], { stdio: 'ignore' });
}

function run(dir, msg) {
  const args = [path.join(__dirname, '..', 'bin', 'rmt'), 'guard-commit'];
  if (msg !== undefined) {
    const f = path.join(dir, '.git', 'MSG');
    fs.writeFileSync(f, msg + '\n');
    args.push('--msg-file', f);
  }
  const r = spawnSync('node', args, { cwd: dir, encoding: 'utf8' });
  return { code: r.status, stderr: r.stderr };
}

test('blocks disallowed files on a protected branch', () => {
  const dir = setup();
  stage(dir, 'src/a.js');
  const r = run(dir, 'feat: x');
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /Disallowed files: src\/a\.js/);
});

test('allows allowOnProtected files', () => {
  const dir = setup();
  stage(dir, 'docs/x.md');
  assert.strictEqual(run(dir, 'docs: x').code, 0);
});

test('allows other branches', () => {
  const dir = setup(CONFIG, { branch: 'feat/x' });
  stage(dir, 'src/a.js');
  assert.strictEqual(run(dir, 'feat: x').code, 0);
});

test('allows during a merge', () => {
  const dir = setup();
  stage(dir, 'src/a.js');
  fs.writeFileSync(path.join(dir, '.git', 'MERGE_HEAD'), 'a'.repeat(40) + '\n');
  assert.strictEqual(run(dir, 'merge').code, 0);
});

test('allows without config', () => {
  const dir = setup(null);
  stage(dir, 'src/a.js');
  assert.strictEqual(run(dir, 'feat: x').code, 0);
});

test('release files need chore(release)', () => {
  const dir = setup();
  stage(dir, 'package.json');
  assert.strictEqual(run(dir, 'chore(release): 1.0.0').code, 0);
  assert.strictEqual(run(dir, 'feat: x').code, 2);
});

const FAKE = 'ghp' + '_' + 'aB3dE5gH7jK9mN1pQ2sT4vW6yZ8bC0dF2hJ4';

function stageText(dir, file, text) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  execFileSync('git', ['-C', dir, 'add', file], { stdio: 'ignore' });
}

test('blocks a staged secret on any branch without printing it', () => {
  const dir = setup(CONFIG, { branch: 'feat/x' });
  stageText(dir, 'src/a b.js', 'one\nconst k = "' + FAKE + '";\n');
  const r = run(dir, 'feat: x');
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /src\/a b\.js:2 GitHub token/);
  assert.ok(!r.stderr.includes(FAKE));
});

test('secret scan exceptions', () => {
  const cases = [
    [CONFIG, 'a.js', FAKE + ' // rmt:allow-secret\n'],
    [CONFIG, 'a.js', 'ghp' + '_' + 'x'.repeat(36) + '\n'],
    [CONFIG, 'a.js', 'AKIA' + 'IOSFODNN7EXAMPLE\n'],
    [CONFIG, 'a.js', 'password = "hunter2"\n'],
    [{ ...CONFIG, guard: { secretsAllow: ['test/fixtures/**'] } }, 'test/fixtures/k.txt', FAKE + '\n'],
    [{ ...CONFIG, guard: { secrets: false } }, 'a.js', FAKE + '\n'],
  ];
  for (const [cfg, file, text] of cases) {
    const dir = setup(cfg, { branch: 'feat/x' });
    stageText(dir, file, text);
    const r = run(dir, 'feat: x');
    assert.strictEqual(r.code, 0, file + ' ' + r.stderr);
    assert.strictEqual(r.stderr, '');
  }
});

test('removing a secret is allowed', () => {
  const dir = setup(CONFIG, { branch: 'feat/x' });
  stageText(dir, 'a.js', FAKE + '\n');
  execFileSync('git', ['-C', dir, 'commit', '-m', 'x'], { stdio: 'ignore' });
  stageText(dir, 'a.js', 'clean\n');
  assert.strictEqual(run(dir, 'feat: x').code, 0);
});
