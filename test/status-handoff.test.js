const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const sf = require('../lib/statusfile');

function baseEnv(dir, coordDir, extra = {}) {
  return {
    AUTOPILOT_DIR: dir,
    COORD_DIR: coordDir,
    RMT_SESSION_ID: '',
    CLAUDE_CODE_SESSION_ID: '',
    ANTIGRAVITY_CONVERSATION_ID: '',
    COORD_WHO: '',
    RMT_USAGE_CACHE: path.join(dir, 'usage-cache.json'),
    ANTHROPIC_API_KEY: 'sk-test-dummy',
    ...extra,
  };
}

function setup(cfg = {}, statusText = null) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, ...cfg }));
  if (statusText !== null) fs.writeFileSync(path.join(repo, 'STATUS.md'), statusText);
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'add workflow files'], { stdio: 'ignore' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-ap-'));
  const coordDir = path.join(tmpRoot(), 'coord');
  return { repo, dir, coordDir };
}

test('rmt status outputs text and json, skipping Claude fields when claude omitted', () => {
  const agyOnly = setup({ hosts: ['antigravity'] }, 'IN_PROGRESS\nHANDOFF worker 2026-12-01: green\n');
  const env = baseEnv(agyOnly.dir, agyOnly.coordDir, { RMT_SESSION_ID: 's1' });
  runRmt(['goal', 'set', 'ship docs'], { cwd: agyOnly.repo, env });

  const r = runRmt(['status'], { cwd: agyOnly.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^status: IN_PROGRESS/m);
  assert.match(r.stdout, /^goal: ship docs/m);
  assert.doesNotMatch(r.stdout, /^usage:/m);
  assert.doesNotMatch(r.stdout, /^budget:/m);
  assert.doesNotMatch(r.stdout, /^autopilot:/m);

  const rJson = runRmt(['status', '--json'], { cwd: agyOnly.repo, env });
  assert.strictEqual(rJson.code, 0, rJson.stderr);
  const parsed = JSON.parse(rJson.stdout);
  assert.strictEqual(parsed.status, 'IN_PROGRESS');
  assert.strictEqual(parsed.usage, null);
  assert.strictEqual(parsed.autopilot, null);
  assert.strictEqual(parsed.goal.text, 'ship docs');

  const both = setup({ hosts: ['claude', 'antigravity'] }, 'IN_PROGRESS\n');
  const rBoth = runRmt(['status', '--json'], { cwd: both.repo, env: baseEnv(both.dir, both.coordDir, { RMT_SESSION_ID: 's2' }) });
  assert.strictEqual(rBoth.code, 0, rBoth.stderr);
  const pb = JSON.parse(rBoth.stdout);
  assert.ok(pb.usage && pb.budget && pb.autopilot);
});

test('rmt status --catchup outputs handoffs, dirty state, and commits since handoff date', () => {
  const t = setup({}, 'IN_PROGRESS\nHANDOFF alpha 2020-01-01: old work\n');
  fs.writeFileSync(path.join(t.repo, 'README.md'), 'dirty\n');
  const env = baseEnv(t.dir, t.coordDir);

  const r = runRmt(['status', '--catchup'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /HANDOFF alpha 2020-01-01: old work/);
  assert.match(r.stdout, /dirty: 1 file\(s\)/);
  assert.match(r.stdout, /commits_since 2020-01-01:/);

  const rJson = runRmt(['status', '--catchup', '--json'], { cwd: t.repo, env });
  assert.strictEqual(rJson.code, 0, rJson.stderr);
  const pj = JSON.parse(rJson.stdout);
  assert.strictEqual(pj.sinceDate, '2020-01-01');
  assert.strictEqual(pj.dirty.length, 1);
  assert.ok(pj.commitsSince.length >= 1);
});

test('rmt status --catchup lists task branches that conflict', () => {
  const t = setup({ git: { mode: 'local', worktreeDir: 'worktrees' } }, 'IN_PROGRESS\n');
  const g = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  for (const [name, file] of [['a', 'f.txt'], ['b', 'f.txt'], ['c', 'other.txt']]) {
    const wt = path.join(t.repo, 'worktrees', name);
    g(t.repo, 'worktree', 'add', '-b', name, wt);
    fs.writeFileSync(path.join(wt, file), name + '\n');
    g(wt, 'add', '-A');
    g(wt, 'commit', '-m', name);
  }
  const env = baseEnv(t.dir, t.coordDir);
  assert.match(runRmt(['status', '--catchup'], { cwd: t.repo, env }).stdout, /conflicts:\n {2}a and b: f\.txt\ngoal:/);
  const j = JSON.parse(runRmt(['status', '--catchup', '--json'], { cwd: t.repo, env }).stdout);
  assert.deepStrictEqual(j.conflicts, [{ a: 'a', b: 'b', files: ['f.txt'] }]);
});

test('rmt handoff validates arguments and replaces same-who handoffs into archive', () => {
  const t = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } }, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);

  const noWho = runRmt(['handoff', 'done'], { cwd: t.repo, env });
  assert.strictEqual(noWho.code, 2);

  const tooLong = runRmt(['handoff', '1\n2\n3\n4\n5\n6', '--who', 'alpha'], { cwd: t.repo, env });
  assert.strictEqual(tooLong.code, 2);

  const r1 = runRmt(['handoff', 'first pass\nnext: review', '--who', 'alpha'], { cwd: t.repo, env });
  assert.strictEqual(r1.code, 0, r1.stderr);
  assert.match(r1.stdout, /committed docs\(status\): handoff alpha/);

  const today = new Date().toISOString().slice(0, 10);
  let status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, new RegExp(`^IN_PROGRESS\\nHANDOFF alpha ${today}: first pass\\nHANDOFF alpha ${today}: next: review`));

  const r2 = runRmt(['handoff', `HANDOFF alpha 2026-11-01: second pass`, '--who', 'alpha'], { cwd: t.repo, env });
  assert.strictEqual(r2.code, 0, r2.stderr);

  status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  const handoffMatches = status.match(/^HANDOFF alpha /gm) || [];
  assert.strictEqual(handoffMatches.length, 1);
  assert.match(status, new RegExp(`HANDOFF alpha ${today}: second pass`));

  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(arch, new RegExp(`HANDOFF alpha ${today}: first pass`));
  assert.match(arch, new RegExp(`HANDOFF alpha ${today}: next: review`));
});

test('rmt handoff archives overflow beyond 30 lines chronologically and runs coord bye unless --keep-coord', () => {
  const oldLines = Array.from({ length: 31 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')} log ${i + 1}`);
  const t = setup(
    { git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } },
    ['IN_PROGRESS', ...oldLines].join('\n') + '\n'
  );
  fs.mkdirSync(t.coordDir, { recursive: true });
  const env = baseEnv(t.dir, t.coordDir, { COORD_WHO: 'worker-a', RMT_SESSION_ID: 'sa' });
  assert.strictEqual(runRmt(['coord', 'hello', 'working'], { cwd: t.repo, env }).code, 0);

  const rKeep = runRmt(['handoff', 'paused cleanly', '--keep-coord'], { cwd: t.repo, env });
  assert.strictEqual(rKeep.code, 0, rKeep.stderr);
  assert.ok(fs.existsSync(path.join(t.coordDir, 'sessions', 'worker-a')));

  const statusLines = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8').trimEnd().split(/\r?\n/);
  assert.strictEqual(statusLines.length, 32);
  assert.match(statusLines[2], /^- 2026-11-02 log 2$/);

  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(arch, /2026-11-01 log 1/);

  const rBye = runRmt(['handoff', 'all done'], { cwd: t.repo, env });
  assert.strictEqual(rBye.code, 0, rBye.stderr);
  assert.strictEqual(fs.existsSync(path.join(t.coordDir, 'sessions', 'worker-a')), false);
});

test('rmt handoff skips commit when STATUS.md is git-ignored or disallowed on protected branch', () => {
  const ignored = setup();
  fs.appendFileSync(path.join(ignored.repo, '.git', 'info', 'exclude'), '\nSTATUS.md\ndocs/STATUS_ARCHIVE.md\n');
  fs.writeFileSync(path.join(ignored.repo, 'STATUS.md'), 'IN_PROGRESS\n');
  const rIgn = runRmt(['handoff', 'local-only handoff', '--who', 'alpha'], {
    cwd: ignored.repo,
    env: baseEnv(ignored.dir, ignored.coordDir),
  });
  assert.strictEqual(rIgn.code, 0, rIgn.stderr);
  assert.match(rIgn.stdout, /status file is git-ignored; commit skipped/);

  const prot = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: [] } }, 'IN_PROGRESS\n');
  const rProt = runRmt(['handoff', 'blocked commit', '--who', 'alpha'], {
    cwd: prot.repo,
    env: baseEnv(prot.dir, prot.coordDir),
  });
  assert.strictEqual(rProt.code, 0, rProt.stderr);
  assert.match(rProt.stdout, /on protected branch main and not in git\.allowOnProtected; commit skipped/);
});

test('rmt handoff commits only STATUS files via pathspec without sweeping pre-staged files', () => {
  const t = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } }, 'IN_PROGRESS\n');
  fs.writeFileSync(path.join(t.repo, 'README.md'), 'pre-staged unrelated edit\n');
  execFileSync('git', ['-C', t.repo, 'add', 'README.md'], { stdio: 'ignore' });

  const r = runRmt(['handoff', 'clean handoff', '--who', 'alpha'], {
    cwd: t.repo,
    env: baseEnv(t.dir, t.coordDir),
  });
  assert.strictEqual(r.code, 0, r.stderr);
  const committed = execFileSync('git', ['-C', t.repo, 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf8' });
  assert.match(committed, /^STATUS\.md$/m);
  assert.doesNotMatch(committed, /README\.md/);
  const staged = execFileSync('git', ['-C', t.repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8' });
  assert.match(staged, /^README\.md$/m);
});

test('rmt handoff from feature worktree surfaces in catchup across checkouts and respects allowOnProtected', () => {
  const strictRepo = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: [] } }, 'IN_PROGRESS\n');
  const wt1 = path.join(strictRepo.repo, 'worktrees', 'feat-alpha');
  execFileSync('git', ['-C', strictRepo.repo, 'worktree', 'add', wt1, '-b', 'feat/alpha', 'main'], { stdio: 'ignore' });

  const r1 = runRmt(['handoff', 'finished strict feature work'], {
    cwd: wt1,
    env: baseEnv(strictRepo.dir, strictRepo.coordDir),
  });
  assert.strictEqual(r1.code, 0, r1.stderr);
  assert.match(r1.stdout, /committed docs\(status\): handoff feat-alpha/);

  const cuMain = runRmt(['status', '--catchup', '--json'], {
    cwd: strictRepo.repo,
    env: baseEnv(strictRepo.dir, strictRepo.coordDir),
  });
  assert.strictEqual(cuMain.code, 0, cuMain.stderr);
  const parsed = JSON.parse(cuMain.stdout);
  assert.ok(parsed.handoffs.some((l) => /HANDOFF feat-alpha .*: finished strict feature work/.test(l)));

  const allowRepo = setup(
    { git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } },
    'IN_PROGRESS\n'
  );
  const wt2 = path.join(allowRepo.repo, 'worktrees', 'feat-beta');
  execFileSync('git', ['-C', allowRepo.repo, 'worktree', 'add', wt2, '-b', 'feat/beta', 'main'], { stdio: 'ignore' });
  const r2 = runRmt(['handoff', 'shared main handoff'], {
    cwd: wt2,
    env: baseEnv(allowRepo.dir, allowRepo.coordDir),
  });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.match(fs.readFileSync(path.join(allowRepo.repo, 'STATUS.md'), 'utf8'), /HANDOFF feat-beta .*: shared main handoff/);
});

test('rmt handoff preserves headings and blank lines and excludes them from the 30-line cap', () => {
  const dated = Array.from({ length: 31 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')} log ${i + 1}`);
  const initial = ['IN_PROGRESS', '', '## Handoff', '(none yet)', '', '## Log', ...dated].join('\n') + '\n';
  const t = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } }, initial);

  const r = runRmt(['handoff', 'preserve sections', '--who', 'alpha'], {
    cwd: t.repo,
    env: baseEnv(t.dir, t.coordDir),
  });
  assert.strictEqual(r.code, 0, r.stderr);

  const body = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.doesNotMatch(body, /\(none yet\)/);
  assert.match(body, /^## Handoff\nHANDOFF alpha \d{4}-\d{2}-\d{2}: preserve sections\n\n## Log\n- 2026-11-02 log 2/m);
  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(arch, /2026-11-01 log 1/);
  assert.doesNotMatch(arch, /## Handoff|## Log|\(none yet\)/);
});

const ALLOW_CFG = { git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } };
const KEEP_CFG = { ...ALLOW_CFG, state: { supersedeHandoffs: false } };
const todayStr = () => new Date().toISOString().slice(0, 10);

test('handoff on a task branch tags the branch, on the base branch it does not', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  const wt = path.join(t.repo, 'worktrees', 'feat-x');
  execFileSync('git', ['-C', t.repo, 'worktree', 'add', wt, '-b', 'feature/x', 'main'], { stdio: 'ignore' });
  const r = runRmt(['handoff', 'a', '--who', 'w'], { cwd: wt, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), new RegExp(`^HANDOFF w ${todayStr()} \\[feature/x\\]: a$`, 'm'));
  const r2 = runRmt(['handoff', 'b', '--who', 'v'], { cwd: t.repo, env });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.match(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), new RegExp(`^HANDOFF v ${todayStr()}: b$`, 'm'));
});

test('handoff keeps at most maxHandoffs entries and archives the oldest verbatim', () => {
  const t = setup(KEEP_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  for (const w of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const r = runRmt(['handoff', 'work ' + w, '--who', w], { cwd: t.repo, env });
    assert.strictEqual(r.code, 0, r.stderr);
  }
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.strictEqual((status.match(/^HANDOFF /gm) || []).length, 5);
  assert.doesNotMatch(status, /HANDOFF a /);
  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(arch, new RegExp(`^HANDOFF a ${todayStr()}: work a$`, 'm'));
});

test('handoff --done retires the own entry and writes a dated line', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  assert.strictEqual(runRmt(['handoff', 'in flight', '--who', 'w'], { cwd: t.repo, env }).code, 0);
  const r = runRmt(['handoff', '--done', 'shipped', '--who', 'w'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /handoff closed for w/);
  assert.match(r.stdout, /moved 1 line\(s\)/);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, new RegExp(`^- ${todayStr()}: shipped$`, 'm'));
  assert.doesNotMatch(status, /HANDOFF w/);
  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(arch, new RegExp(`^HANDOFF w ${todayStr()}: in flight$`, 'm'));
});

test('handoff --done without an own handoff still writes the dated line', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const r = runRmt(['handoff', '--done', 'finished', '--who', 'w'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), new RegExp(`^- ${todayStr()}: finished$`, 'm'));
});

test('handoff --takes-over retires the named entry and reports an unknown name', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  assert.strictEqual(runRmt(['handoff', 'old work', '--who', 'old'], { cwd: t.repo, env }).code, 0);
  const r = runRmt(['handoff', 'continuing', '--who', 'new', '--takes-over', 'old', '--takes-over', 'ghost'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /no handoff for ghost/);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.doesNotMatch(status, /HANDOFF old/);
  assert.match(status, /HANDOFF new /);
  assert.match(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /HANDOFF old /);
});

test('handoff --done with positional text or a multi-line summary is a usage error', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  assert.strictEqual(runRmt(['handoff', 'text', '--done', 'x', '--who', 'w'], { cwd: t.repo, env }).code, 2);
  assert.strictEqual(runRmt(['handoff', '--done', 'a\nb', '--who', 'w'], { cwd: t.repo, env }).code, 2);
});

test('handoff normalises legacy - HANDOFF lines on write', () => {
  const t = setup(KEEP_CFG, 'IN_PROGRESS\n- HANDOFF 2026-12-01 (other, x): legacy\n');
  const r = runRmt(['handoff', 'new one', '--who', 'w'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, /^HANDOFF 2026-12-01 \(other, x\): legacy$/m);
  assert.doesNotMatch(status, /^- HANDOFF/m);
});

test('handoff appends to an archive without a trailing newline on a new line and creates a missing archive', () => {
  const dated = Array.from({ length: 31 }, (_, i) => `- 2026-11-${String(i + 1).padStart(2, '0')}: n${i + 1}`);
  const t = setup(ALLOW_CFG, ['IN_PROGRESS', ...dated].join('\n') + '\n');
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), '# Status archive\n\nlast line');
  const r = runRmt(['handoff', 'x', '--who', 'w'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), '# Status archive\n\nlast line\n- 2026-11-01: n1\n');

  const u = setup(ALLOW_CFG, ['IN_PROGRESS', ...dated].join('\n') + '\n');
  const r2 = runRmt(['handoff', 'x', '--who', 'w'], { cwd: u.repo, env: baseEnv(u.dir, u.coordDir) });
  assert.strictEqual(r2.code, 0, r2.stderr);
  assert.strictEqual(fs.readFileSync(path.join(u.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), '# Status archive\n\n- 2026-11-01: n1\n');
});

test('status add writes a dated line and caps at maxDated', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  for (let i = 1; i <= 31; i++) {
    const r = runRmt(['status', 'add', 'note ' + i], { cwd: t.repo, env });
    assert.strictEqual(r.code, 0, r.stderr);
  }
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.strictEqual((status.match(/^- \d{4}-\d{2}-\d{2}: /gm) || []).length, 30);
  assert.doesNotMatch(status, /: note 1$/m);
  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(arch, new RegExp(`^- ${todayStr()}: note 1$`, 'm'));
});

test('status add rejects multi-line text', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  const r = runRmt(['status', 'add', 'one\ntwo'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 2);
  const r2 = runRmt(['status', 'add'], { cwd: t.repo, env });
  assert.strictEqual(r2.code, 2);
});

test('status tidy on the messy fixture keeps the shape and conserves every line', () => {
  const original = fs.readFileSync(path.join(__dirname, 'fixtures', 'status-messy.md'), 'utf8');
  const t = setup(ALLOW_CFG, original);
  const r = runRmt(['status', 'tidy'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  const arch = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.strictEqual(status.split('\n')[0], 'IN_PROGRESS');
  assert.ok(sf.handoffItems(sf.parse(status)).length <= 5);
  assert.ok((status.match(/^- \d{4}-\d{2}-\d{2}/gm) || []).length <= 30);
  assert.match(status, /^- Gotchas:/m);
  assert.doesNotMatch(status, /^(RESOLVED|Note:)/m);
  const movedOut = r.stdout.split('\n').filter((l) => l.startsWith('moved: ')).map((l) => l.slice(7));
  assert.ok(movedOut.length > 0);
  for (const l of movedOut) assert.ok(arch.split('\n').includes(l), l);
  const norm = (l) => l.replace(/^-\s+(?=HANDOFF)/, '').replace(/^(?=\d{4}-\d{2}-\d{2})/, '- ');
  const origLines = original.split('\n').slice(1).filter((l) => l.trim() !== '').map(norm);
  const after = [...status.split('\n').slice(1), ...arch.split('\n').slice(1)].filter((l) => l.trim() !== '').map(norm);
  for (const l of origLines) assert.ok(after.includes(l), 'lost: ' + l);
  const again = runRmt(['status', 'tidy'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(again.code, 0, again.stderr);
  assert.match(again.stdout, /nothing to tidy/);
});

test('status tidy --dry-run changes nothing', () => {
  const original = fs.readFileSync(path.join(__dirname, 'fixtures', 'status-messy.md'), 'utf8');
  const t = setup(ALLOW_CFG, original);
  const r = runRmt(['status', 'tidy', '--dry-run'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^moved: /m);
  assert.strictEqual(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), original);
  assert.ok(!fs.existsSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md')));
});

test('status tidy on a clean or missing file prints nothing to tidy', () => {
  const clean = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const missing = setup(ALLOW_CFG);
  const headOnly = setup(ALLOW_CFG, 'IN_PROGRESS');
  for (const t of [clean, missing, headOnly]) {
    const before = execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD']).toString();
    const r = runRmt(['status', 'tidy'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /nothing to tidy/);
    assert.strictEqual(execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD']).toString(), before);
  }
  assert.ok(!fs.existsSync(path.join(missing.repo, 'STATUS.md')));
});

test('status tidy reads the root writeStatus will write to', () => {
  const messy = fs.readFileSync(path.join(__dirname, 'fixtures', 'status-messy.md'), 'utf8');
  const t = setup({ git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: [] } }, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  const wt = path.join(t.repo, 'worktrees', 'feat-x');
  execFileSync('git', ['-C', t.repo, 'worktree', 'add', wt, '-b', 'feature/x', 'main'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(wt, 'STATUS.md'), messy);
  const r = runRmt(['status', 'tidy', '--dry-run'], { cwd: wt, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /nothing to tidy/);
  assert.match(r.stdout, /^moved: /m);
});

test('handoff accepts a copied line that carries the branch tag', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const r = runRmt(['handoff', 'HANDOFF w 2026-12-09 [feature/x]: text here', '--who', 'w'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, new RegExp(`^HANDOFF w ${todayStr()}: text here$`, 'm'));
  assert.doesNotMatch(status, /HANDOFF w [^\n]*HANDOFF/);
});

test('handoff --takes-over matches a name with a slash against its sanitised key', () => {
  const t = setup(ALLOW_CFG, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  assert.strictEqual(runRmt(['handoff', 'old work', '--who', 'feature/old'], { cwd: t.repo, env }).code, 0);
  const r = runRmt(['handoff', 'continuing', '--who', 'new', '--takes-over', 'feature/old'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /no handoff for/);
  assert.doesNotMatch(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), /HANDOFF feature-old/);
});

test('rmt handoff on a privateNotes repo writes STATUS and commits nothing', () => {
  const t = setup({ git: { mode: 'local' }, state: { private: true } });
  const answers = path.join(t.dir, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ project: 'p', testCommand: 'npm test', mode: 'local', base: 'main', merge: 'human', privateNotes: true }));
  const init = runRmt(['init', answers, '--apply'], { cwd: t.repo });
  assert.strictEqual(init.code, 0, init.stderr);
  const head = execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  fs.writeFileSync(path.join(t.repo, 'STATUS.md'), 'IN_PROGRESS\n');
  const r = runRmt(['handoff', 'private handoff', '--who', 'alpha'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /status file is git-ignored; commit skipped/);
  assert.match(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), /HANDOFF alpha .*private handoff/);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), head);
});

test('rmt status tidy on a privateNotes repo moves archived lines and commits nothing', () => {
  const t = setup({ git: { mode: 'local' }, state: { private: true, maxDated: 2 } });
  const answers = path.join(t.dir, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ project: 'p', testCommand: 'npm test', mode: 'local', base: 'main', merge: 'human', privateNotes: true }));
  assert.strictEqual(runRmt(['init', answers, '--apply'], { cwd: t.repo }).code, 0);
  const head = execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  fs.writeFileSync(path.join(t.repo, 'STATUS.md'), 'IN_PROGRESS\n\n- 2026-12-01: a\n- 2026-12-02: b\n- 2026-12-03: c\n- 2026-12-04: d\n');
  const r = runRmt(['status', 'tidy'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /2026-12-01: a/);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), head);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'status', '--porcelain', '--', 'STATUS.md', 'docs/STATUS_ARCHIVE.md'], { encoding: 'utf8' }), '');
});

test('rmt handoff archives other untagged handoffs', () => {
  const t = setup(
    { git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } },
    'IN_PROGRESS\nHANDOFF old 2026-12-01: x\n'
  );
  const env = baseEnv(t.dir, t.coordDir, { COORD_WHO: 'me' });
  const r = runRmt(['handoff', 'new'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /moved 1 line/);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.doesNotMatch(status, /HANDOFF old/);
  assert.match(status, /HANDOFF me \d{4}-\d\d-\d\d: new/);
  assert.match(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /HANDOFF old 2026-12-01: x/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(t.coordDir, 'handoffs.json'), 'utf8')).archived[0].name, 'old');
});

test('rmt handoff still writes STATUS when the handoff state file cannot be written', () => {
  const t = setup({}, 'IN_PROGRESS\nHANDOFF old 2026-11-01: x\n');
  fs.mkdirSync(path.join(t.coordDir, 'handoffs.json'), { recursive: true });
  const env = baseEnv(t.dir, t.coordDir);
  const r = runRmt(['handoff', 'new work', '--who', 'alpha', '--keep-coord'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, /HANDOFF alpha .*: new work/);
  assert.doesNotMatch(status, /HANDOFF old /);
});

const ARCHIVE_TWO_BLOCKS = '# Status archive\n\nHANDOFF a 2026-12-01: old one\nHANDOFF b 2026-12-02: other\nHANDOFF a 2026-12-05: new one\nHANDOFF a 2026-12-05: new two\n';

test('rmt handoff --restore moves the newest archived block back', () => {
  const t = setup(
    { git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } },
    'IN_PROGRESS\n'
  );
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), ARCHIVE_TWO_BLOCKS);
  const r = runRmt(['handoff', '--restore', 'a', '--who', 'me', '--keep-coord'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /restored handoff for a - committed/);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, /HANDOFF a 2026-12-05: new one\nHANDOFF a 2026-12-05: new two/);
  assert.doesNotMatch(status, /2026-12-01/);
  const archive = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(archive, /HANDOFF a 2026-12-01: old one/);
  assert.match(archive, /HANDOFF b 2026-12-02: other/);
  assert.doesNotMatch(archive, /2026-12-05/);
  const log = execFileSync('git', ['-C', t.repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' });
  assert.match(log, /restore handoff a/);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'status', '--porcelain', '--', 'STATUS.md', 'docs/STATUS_ARCHIVE.md'], { encoding: 'utf8' }), '');
});

test('rmt handoff --restore reports a missing name', () => {
  const t = setup({}, 'IN_PROGRESS\n');
  const r = runRmt(['handoff', '--restore', 'ghost', '--who', 'me', '--keep-coord'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout + r.stderr, /no archived handoff for ghost/);
});

test('rmt handoff --restore works when STATUS and archive are git-ignored', () => {
  const t = setup({}, 'IN_PROGRESS\n');
  fs.appendFileSync(path.join(t.repo, '.git', 'info', 'exclude'), '\nSTATUS.md\ndocs/STATUS_ARCHIVE.md\n');
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), ARCHIVE_TWO_BLOCKS);
  const head = execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const r = runRmt(['handoff', '--restore', 'a', '--who', 'me', '--keep-coord'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /commit skipped/);
  assert.strictEqual(execFileSync('git', ['-C', t.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }), head);
  assert.match(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), /HANDOFF a 2026-12-05: new one/);
  assert.doesNotMatch(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /2026-12-05/);
});

test('rmt handoff --restore rejects --restore with text, --done or --takes-over', () => {
  const t = setup({}, 'IN_PROGRESS\n');
  const env = baseEnv(t.dir, t.coordDir);
  for (const args of [['text'], ['--done', 'x'], ['--takes-over', 'z']]) {
    const r = runRmt(['handoff', '--restore', 'a', ...args, '--who', 'me'], { cwd: t.repo, env });
    assert.strictEqual(r.code, 2);
    assert.match(r.stderr, /--restore cannot be combined/);
  }
});

test('rmt handoff --restore brings back only the newest of adjacent same-name blocks', () => {
  const t = setup({}, 'IN_PROGRESS\n');
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), '# Status archive\n\nHANDOFF a 2026-12-01: old\nHANDOFF a 2026-12-03: newer\n');
  const r = runRmt(['handoff', '--restore', 'a', '--who', 'me', '--keep-coord', '--no-commit'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  const status = fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
  assert.match(status, /2026-12-03: newer/);
  assert.doesNotMatch(status, /2026-12-01/);
  const archive = fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
  assert.match(archive, /2026-12-01: old/);
  assert.doesNotMatch(archive, /2026-12-03/);
});

test('rmt handoff --restore refuses when STATUS is at the handoff cap and the restored one would drop out', () => {
  const full = 'IN_PROGRESS\nHANDOFF p 2026-12-10: x\nHANDOFF q 2026-12-11: y\n';
  const t = setup({ state: { maxHandoffs: 2 } }, full);
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  const arch = '# Status archive\n\nHANDOFF a 2026-12-01: old\n';
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), arch);
  const r = runRmt(['handoff', '--restore', 'a', '--who', 'me', '--keep-coord', '--no-commit'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /cannot restore a: STATUS.md is at its handoff cap \(state.maxHandoffs = 2\); close one with rmt handoff --done first/);
  assert.strictEqual(fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8'), full);
  assert.strictEqual(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), arch);
});

test('rmt handoff --restore reports a displaced current handoff', () => {
  const t = setup({}, 'IN_PROGRESS\nHANDOFF a 2026-12-09: current\n');
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), '# Status archive\n\nHANDOFF a 2026-12-01: old\n');
  const r = runRmt(['handoff', '--restore', 'a', '--who', 'me', '--keep-coord', '--no-commit'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /archived current handoff for a[\s\S]*restored handoff for a/);
  assert.match(fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8'), /2026-12-09: current/);
});

const PR_CFG = { git: { mode: 'pr', base: 'main', protected: ['main'], allowOnProtected: ['STATUS.md', 'docs/STATUS_ARCHIVE.md'] } };

function readStatus(t) {
  return fs.readFileSync(path.join(t.repo, 'STATUS.md'), 'utf8');
}

function readArchive(t) {
  return fs.readFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8');
}

test('rmt handoff --done archives another untagged handoff', () => {
  const t = setup(PR_CFG, 'IN_PROGRESS\nHANDOFF old 2026-12-01: x\n');
  const env = baseEnv(t.dir, t.coordDir, { COORD_WHO: 'me' });
  const r = runRmt(['handoff', '--done', 'finished it'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(readStatus(t), /HANDOFF old/);
  assert.match(readArchive(t), /HANDOFF old 2026-12-01: x/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(t.coordDir, 'handoffs.json'), 'utf8')).archived[0].name, 'old');
});

test('rmt handoff --takes-over retires the named session and archives a third untagged handoff', () => {
  const t = setup(PR_CFG, 'IN_PROGRESS\nHANDOFF x 2026-12-01: ex\nHANDOFF third 2026-12-02: other\n');
  const env = baseEnv(t.dir, t.coordDir, { COORD_WHO: 'me' });
  const r = runRmt(['handoff', 'carrying on', '--takes-over', 'x'], { cwd: t.repo, env });
  assert.strictEqual(r.code, 0, r.stderr);
  const status = readStatus(t);
  assert.doesNotMatch(status, /HANDOFF x /);
  assert.doesNotMatch(status, /HANDOFF third/);
  assert.match(status, /HANDOFF me \d{4}-\d\d-\d\d: carrying on/);
  const archive = readArchive(t);
  assert.match(archive, /HANDOFF x 2026-12-01: ex/);
  assert.match(archive, /HANDOFF third 2026-12-02: other/);
});

test('rmt handoff keeps the handoff of a live session and asks it once', () => {
  const t = setup(PR_CFG, 'IN_PROGRESS\nHANDOFF alive 2026-12-01: parked\n');
  fs.mkdirSync(path.join(t.coordDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(t.coordDir, 'sessions', 'alive'), 'working\n');
  const env = baseEnv(t.dir, t.coordDir, { COORD_WHO: 'me' });
  assert.strictEqual(runRmt(['handoff', 'first'], { cwd: t.repo, env }).code, 0);
  assert.strictEqual(runRmt(['handoff', 'second'], { cwd: t.repo, env }).code, 0);
  assert.match(readStatus(t), /HANDOFF alive 2026-12-01: parked/);
  const bdir = path.join(t.coordDir, 'broadcast');
  const asks = fs.readdirSync(bdir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(bdir, f), 'utf8')));
  assert.strictEqual(asks.length, 1);
  assert.strictEqual(asks[0].cmd, 'ask');
  assert.strictEqual(asks[0].to, 'alive');
});

test('a restored handoff stays when another session writes later', () => {
  const t = setup(PR_CFG, 'IN_PROGRESS\nHANDOFF a 2026-12-01: old\n');
  const run = (args, who) => runRmt(args, { cwd: t.repo, env: baseEnv(t.dir, t.coordDir, { COORD_WHO: who }) });
  assert.strictEqual(run(['handoff', 'mine', '--keep-coord'], 'me').code, 0);
  assert.doesNotMatch(readStatus(t), /HANDOFF a /);
  const r = run(['handoff', '--restore', 'a', '--keep-coord'], 'me');
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(readStatus(t), /HANDOFF a 2026-12-01: old/);
  assert.strictEqual(run(['handoff', 'later', '--keep-coord'], 'other').code, 0);
  assert.match(readStatus(t), /HANDOFF a 2026-12-01: old/);
  const state = JSON.parse(fs.readFileSync(path.join(t.coordDir, 'handoffs.json'), 'utf8'));
  assert.ok(!(state.archived || []).some((a) => a.name === 'a'));
  assert.ok(state.restored['a|2026-12-01'].at);
});

test('rmt handoff --restore keeps CRLF-free lines from a CRLF archive', () => {
  const t = setup(PR_CFG, 'IN_PROGRESS\n');
  fs.mkdirSync(path.join(t.repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, 'docs', 'STATUS_ARCHIVE.md'), '# Status archive\r\n\r\nHANDOFF a 2026-12-01: one\r\n  two\r\n');
  const r = runRmt(['handoff', '--restore', 'a', '--who', 'me', '--keep-coord', '--no-commit'], { cwd: t.repo, env: baseEnv(t.dir, t.coordDir) });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.doesNotMatch(readStatus(t), /\r\n? *two\r|two\r/);
  assert.match(readStatus(t), /two\n/);
});
