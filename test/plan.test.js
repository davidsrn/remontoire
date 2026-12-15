const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo } = require('./helpers');
const { planReminder } = require('../lib/plan');

const CONFIG = { git: { base: 'main' }, state: { plan: 'PLAN.md' } };
const PLAN = [
  '- [ ] M21.62 Build the Infall calibre',
  '  - [x] T1 [medium] InfallKinematics: going train',
  '  - [ ] T10 [high] glowSpec(partId)',
  '- [ ] M21.6 Short id',
  '- [x] M21.53 Localisation es/de/fr/it',
  '- [ ] Task 3 login',
  '- [ ] M21.9 Standins',
  '  - [ ] T5 [low] standin t37s',
  '',
].join('\n');

function repoWith(plan) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, 'PLAN.md'), plan);
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'plan'], { stdio: 'ignore' });
  return repo;
}

test('planReminder: unticked subtask names its line, ticked subtask is quiet', () => {
  const repo = repoWith(PLAN);
  assert.match(
    planReminder(repo, CONFIG, 'feature/M21.9-T5-standin-t37s'),
    /PLAN TICK MISSING: PLAN\.md on main still has "M21\.9 T5 \[low\] standin t37s" unticked for merged branch feature\/M21\.9-T5-standin-t37s\./
  );
  assert.strictEqual(planReminder(repo, CONFIG, 'feature/M21.62-T1-infall-kinematics'), null);
});

test('planReminder: T1 does not match T10', () => {
  const repo = repoWith(PLAN);
  assert.match(planReminder(repo, CONFIG, 'feature/M21.62-T10-x'), /T10 \[high\]/);
  const only10 = repoWith('- [ ] M21.62 Build\n  - [ ] T10 [high] glow\n');
  assert.match(planReminder(only10, CONFIG, 'feature/M21.62-T1-x'), /^PLAN LINE MISSING: .*M21\.62 T1 /);
});

test('planReminder: parent-only branch', () => {
  const repo = repoWith('- [ ] M21.53 (owner) Localisation\n');
  assert.match(planReminder(repo, CONFIG, 'feature/M21.53-l10n'), /M21\.53 \(owner\) Localisation/);
});

test('planReminder: M21.6 does not match M21.62 and the reverse', () => {
  const repo = repoWith('- [ ] M21.62 Long id\n');
  assert.strictEqual(planReminder(repo, CONFIG, 'feature/M21.6-x'), null);
  const short = repoWith('- [ ] M21.6 Short id\n');
  assert.strictEqual(planReminder(short, CONFIG, 'feature/M21.62-x'), null);
});

test('planReminder: ticked on origin base only is quiet', () => {
  const repo = repoWith('- [ ] M21.53 Localisation\n');
  const bare = path.join(path.dirname(repo), 'origin.git');
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'ignore' });
  g('remote', 'add', 'origin', bare);
  g('checkout', '-b', 'tmp');
  fs.writeFileSync(path.join(repo, 'PLAN.md'), '- [x] M21.53 Localisation\n');
  g('commit', '-am', 'tick');
  g('push', 'origin', 'tmp:main');
  g('fetch', 'origin');
  g('checkout', 'main');
  assert.strictEqual(planReminder(repo, CONFIG, 'feature/M21.53-l10n'), null);
});

test('planReminder: no id, no plan file, Task style', () => {
  const repo = repoWith(PLAN);
  assert.strictEqual(planReminder(repo, CONFIG, 'feature/login-page'), null);
  assert.strictEqual(planReminder(repo, { git: { base: 'main' }, state: { plan: 'NOPE.md' } }, 'feature/M21.53-l10n'), null);
  assert.match(planReminder(repo, CONFIG, 'feat/task-3-login'), /"Task 3 login"/);
  assert.match(planReminder(repo, CONFIG, 'feat/task3'), /"Task 3 login"/);
});

test('planReminder and findLine only match task IDs at leading ID position', () => {
  const { parseTaskRef, findLine } = require('../lib/plan');
  const txt = '- [x] F8 done, unblocks F9\n- [ ] F9 [medium]: launch plugin\n';
  const ref = parseTaskRef('F9');
  const f = findLine(txt, ref);
  assert.ok(f);
  assert.strictEqual(f.ticked, false);
  assert.match(f.text, /^F9 \[medium\]/);

  const repo = repoWith(txt);
  assert.match(planReminder(repo, CONFIG, 'feat/F9-launch-plugin'), /"F9 \[medium\]: launch plugin"/);
  assert.strictEqual(planReminder(repo, CONFIG, 'feat/F8-done'), null);
});

const FLAT = ['- [ ] M1 parent', '  - [ ] T1 a', '- [ ] T2 b', '  - [ ] T3d c', '- [ ] M2 next', '  - [ ] T2 other', ''].join('\n');

test('parseTaskRef: suffixed subtasks, and unchanged ids, locks and slugs', () => {
  const { parseTaskRef, lockNameFor, canonTaskId } = require('../lib/plan');
  const cases = [
    ['feature/M1-T3d-x', 'M1', 'T3d', 'task-M1-T3d'],
    ['feature/M1-T6b1-x', 'M1', 'T6b1', 'task-M1-T6b1'],
    ['feature/M1-T25.2a-x', 'M1', 'T25.2a', 'task-M1-T25.2a'],
    ['M1-T25.2', 'M1', 'T25.2', 'task-M1-T25.2'],
    ['feature/M1-T25-x', 'M1', 'T25', 'task-M1-T25'],
    ['feature/M1-t1-x', 'M1', 't1', 'task-M1-t1'],
    ['feature/M1-T1-x', 'M1', 'T1', 'task-M1-T1'],
    ['feature/M3-t37s-fix', 'M3', null, 'task-M3'],
    ['feature/M21.9-T5-standin-t37s', 'M21.9', 'T5', 'task-M21.9-T5'],
    ['M21.9-T5-standin-t37s', 'M21.9', 'T5', 'task-M21.9-T5'],
    ['feature/M1-Test', 'M1', null, 'task-M1'],
    ['feature/M1-Tidy-up', 'M1', null, 'task-M1'],
    ['M1', 'M1', null, 'task-M1'],
  ];
  for (const [input, id, sub, lock] of cases) {
    const ref = parseTaskRef(input);
    assert.deepStrictEqual(ref, { id, sub }, input);
    assert.strictEqual(lockNameFor(ref), lock, input);
    assert.strictEqual(canonTaskId(ref), sub ? id + '-' + sub : id, input);
  }
});

test('slugifyTask: dotted suffixed subtask gives a valid dir and branch name', () => {
  const { parseTaskRef, findLine, slugifyTask } = require('../lib/plan');
  const ref = parseTaskRef('M1-T25.2a');
  const f = findLine('- [ ] M1 p\n  - [ ] T25.2a Do the thing\n', ref);
  const slug = slugifyTask(ref, f.text);
  assert.strictEqual(slug, 'M1-T25.2a-do-the-thing');
  execFileSync('git', ['check-ref-format', 'refs/heads/feature/' + slug]);
});

test('findLine: flat subtasks, own children, and no leaking into the next parent', () => {
  const { parseTaskRef, findLine } = require('../lib/plan');
  const t2 = findLine(FLAT, parseTaskRef('M1-T2'));
  assert.deepStrictEqual(t2, { ticked: false, text: 'M1 T2 b', open: ['T3d c'] });
  const t3d = findLine(FLAT, parseTaskRef('M1-T3d'));
  assert.strictEqual(t3d.text, 'M1 T3d c');
  assert.deepStrictEqual(t3d.open, []);
  const m2t2 = findLine(FLAT, parseTaskRef('M2-T2'));
  assert.strictEqual(m2t2.text, 'M2 T2 other');
  assert.strictEqual(findLine(FLAT, parseTaskRef('M1-T9')), null);
  const parent = findLine(FLAT, parseTaskRef('M1'));
  assert.deepStrictEqual(parent.open, ['T1 a', 'T2 b', 'T3d c']);
  assert.strictEqual(findLine(FLAT, parseTaskRef('M2')).open.length, 1);
});

test('findLine: T2 does not match T2b, T20 or T2.1 and the reverse', () => {
  const { parseTaskRef, findLine } = require('../lib/plan');
  const txt = '- [ ] M1 p\n  - [ ] T2b x\n  - [ ] T20 y\n  - [ ] T2.1 z\n';
  assert.strictEqual(findLine(txt, parseTaskRef('M1-T2')), null);
  const only2 = '- [ ] M1 p\n  - [ ] T2 x\n';
  assert.strictEqual(findLine(only2, parseTaskRef('M1-T2b')), null);
  assert.strictEqual(findLine(only2, parseTaskRef('M1-T20')), null);
  assert.strictEqual(findLine(only2, parseTaskRef('M1-T2.1')), null);
});

test('findLine: a heading ends the parent section and a subtask-shaped parent keeps strict indent', () => {
  const { findLine } = require('../lib/plan');
  const txt = '- [ ] M1 p\n## Later\n- [ ] T2 elsewhere\n';
  assert.strictEqual(findLine(txt, { id: 'M1', sub: 'T2' }), null);
  const strict = '- [ ] T2 p\n  - [ ] T3d nested\n- [ ] T3d flat\n';
  assert.strictEqual(findLine(strict, { id: 'T2', sub: 'T3d' }).text, 'T2 T3d nested');
  assert.strictEqual(findLine('- [ ] T2 p\n- [ ] T3d flat\n', { id: 'T2', sub: 'T3d' }), null);
});

test('planReminder: flat subtask, suffixed subtask and parent with open subtasks', () => {
  const repo = repoWith(FLAT);
  assert.match(planReminder(repo, CONFIG, 'feature/M1-T2-x'), /^PLAN OPEN: PLAN\.md on main: "M1 T2 b" still has 1 open subtask \(T3d c\) after merged branch feature\/M1-T2-x\./);
  assert.match(planReminder(repo, CONFIG, 'feature/M1-T1-x'), /PLAN TICK MISSING: PLAN\.md on main still has "M1 T1 a" unticked/);
  assert.match(planReminder(repo, CONFIG, 'feature/M1-T3d-x'), /still has "M1 T3d c" unticked/);
  assert.match(planReminder(repo, CONFIG, 'feature/M2-T2-x'), /still has "M2 T2 other" unticked/);
  const open = planReminder(repo, CONFIG, 'feature/M1-x');
  assert.strictEqual(
    open,
    'PLAN OPEN: PLAN.md on main: "M1 parent" still has 3 open subtasks (T1 a; T2 b; T3d c) after merged branch feature/M1-x. Leave it unticked until they are done.'
  );
  assert.doesNotMatch(open, /tick it/i);
});

test('planReminder: open list is cut at 3 and singular wording', () => {
  const many = repoWith('- [ ] M1 p\n  - [ ] T1 a\n  - [ ] T2 b\n  - [ ] T3 c\n  - [ ] T4 d\n');
  assert.match(planReminder(many, CONFIG, 'feature/M1-x'), /has 4 open subtasks \(T1 a; T2 b; T3 c; \.\.\.\)/);
  const one = repoWith('- [ ] M1 p\n  - [x] T1 a\n  - [ ] T2 b\n');
  assert.match(planReminder(one, CONFIG, 'feature/M1-x'), /has 1 open subtask \(T2 b\) after/);
  const done = repoWith('- [ ] M1 p\n  - [x] T1 a\n');
  assert.match(planReminder(done, CONFIG, 'feature/M1-x'), /^PLAN TICK MISSING/);
});

test('planReminder: subtask with no PLAN line says so and never asks to tick the parent', () => {
  const repo = repoWith(FLAT);
  assert.strictEqual(
    planReminder(repo, CONFIG, 'feature/M1-T9-x'),
    'PLAN LINE MISSING: PLAN.md on main has no line for M1 T9 (merged branch feature/M1-T9-x). Add one or fix the id; do not tick M1 for it.'
  );
  assert.match(planReminder(repo, CONFIG, 'feature/M7-T1-x'), /^PLAN LINE MISSING: .*no line for M7 T1 /);
  assert.strictEqual(planReminder(repo, CONFIG, 'feature/M7-x'), null);
  assert.strictEqual(planReminder(repo, { git: { base: 'main' }, state: { plan: 'NOPE.md' } }, 'feature/M1-T9-x'), null);
});

test('planReminder: git-ignored plan keeps the not tracked wording for the new lines', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.gitignore'), 'PLAN.md\n');
  fs.writeFileSync(path.join(repo, 'PLAN.md'), FLAT);
  execFileSync('git', ['-C', repo, 'add', '.gitignore'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'ignore'], { stdio: 'ignore' });
  assert.match(planReminder(repo, CONFIG, 'feature/M1-T9-x'), /^PLAN LINE MISSING: PLAN\.md \(not tracked\) has no line for M1 T9/);
  assert.match(planReminder(repo, CONFIG, 'feature/M1-x'), /^PLAN OPEN: PLAN\.md \(not tracked\): "M1 parent" still has 3 open subtasks/);
  assert.match(planReminder(repo, CONFIG, 'feature/M1-T1-x'), /^PLAN TICK MISSING: PLAN\.md \(not tracked\) still has "M1 T1 a"/);
});

test('planReminder: lowercase t<n> under an uppercase id without a PLAN line is a slug word', () => {
  const repo = repoWith('- [ ] M1 parent\n- [ ] M2 next\n  - [ ] T2 other\n');
  assert.match(planReminder(repo, CONFIG, 'feature/M1-t21-assets'), /^PLAN TICK MISSING: .*"M1 parent"/);
  assert.match(planReminder(repo, CONFIG, 'feature/M2-t2-x'), /^PLAN TICK MISSING: .*"M2 T2 other"/);
  assert.match(planReminder(repo, CONFIG, 'feature/M1-T21-assets'), /^PLAN LINE MISSING: .*M1 T21/);
  assert.match(planReminder(repo, CONFIG, 'feature/m1-t21-assets'), /^PLAN LINE MISSING: .*m1 t21/);
});

const MARK = 'merged 2026-12-02 PR #12; open: check on a real device';

test('waitingFor: marker positions, nesting and non-markers', () => {
  const { waitingFor } = require('../lib/plan');
  assert.strictEqual(waitingFor('T2 (' + MARK + ') title'), 'check on a real device');
  assert.strictEqual(waitingFor('T2 [low] (' + MARK + ') title'), 'check on a real device');
  assert.strictEqual(waitingFor('**T2** (' + MARK + ')'), 'check on a real device');
  assert.strictEqual(waitingFor('T2 title (' + MARK + ')'), 'check on a real device');
  assert.strictEqual(waitingFor('T2 (Merged x; open: look)'), 'look');
  assert.strictEqual(waitingFor('T2 (merged x; open: check (on a phone) twice) t'), 'check (on a phone) twice');
  assert.strictEqual(waitingFor('T2 (merged x (PR #1); open: look)'), 'look');
  assert.strictEqual(waitingFor('T2 (merged x; open:) t'), null);
  assert.strictEqual(waitingFor('T2 (merged x; open:   ) t'), null);
  assert.strictEqual(waitingFor('T2 (merged x) t'), null);
  assert.strictEqual(waitingFor('T2 (owner; open: look) t'), null);
  assert.strictEqual(waitingFor('T2 plain'), null);
});

test('planCheck: kinds, keys and precedence', () => {
  const { planCheck } = require('../lib/plan');
  assert.strictEqual(planCheck([], 'feature/M1-x'), null);
  assert.strictEqual(planCheck(['- [ ] M1 p\n'], 'feature/login-page'), null);
  const tick = planCheck(['- [ ] M1 p\n  - [x] T1 a\n  - [ ] T2 b\n'], 'feature/M1-T2-x');
  assert.deepStrictEqual(tick, { kind: 'tick', key: { id: 'M1', sub: 'T2' }, text: 'M1 T2 b', open: [], left: null });
  const open = planCheck(['- [ ] M1 p\n  - [ ] T1 a\n'], 'feature/M1-x');
  assert.strictEqual(open.kind, 'open');
  assert.deepStrictEqual(open.open, ['T1 a']);
  const missing = planCheck(['- [ ] M1 p\n'], 'feature/M1-T9-x');
  assert.strictEqual(missing.kind, 'missing');
  assert.deepStrictEqual(missing.key, { id: 'M1', sub: 'T9' });
  assert.strictEqual(planCheck(['- [ ] M2 p\n'], 'feature/M1-x'), null);
  const marked = '- [ ] M1 p\n  - [ ] T2 (' + MARK + ') b\n    - [ ] T2a sub\n';
  const w = planCheck([marked], 'feature/M1-T2-x');
  assert.strictEqual(w.kind, 'waiting');
  assert.strictEqual(w.left, 'check on a real device');
  assert.deepStrictEqual(w.key, { id: 'M1', sub: 'T2' });
  assert.strictEqual(w.open.length, 1);
  const plain = '- [ ] M1 p\n  - [ ] T2 b\n';
  assert.strictEqual(planCheck([plain, marked], 'feature/M1-T2-x').kind, 'waiting');
  assert.strictEqual(planCheck([marked, plain], 'feature/M1-T2-x').kind, 'waiting');
  assert.strictEqual(planCheck([marked, '- [ ] M1 p\n  - [x] T2 b\n'], 'feature/M1-T2-x'), null);
  assert.strictEqual(planCheck(['- [ ] M1 p\n  - [x] T2 b\n', marked], 'feature/M1-T2-x'), null);
  const noOpen = '- [ ] M1 p\n  - [ ] T2 (merged x; open:) b\n';
  assert.strictEqual(planCheck([noOpen], 'feature/M1-T2-x').kind, 'tick');
});

test('planCheck: slug-word fallback gives sub null', () => {
  const { planCheck } = require('../lib/plan');
  const c = planCheck(['- [ ] M1 parent\n'], 'feature/M1-t21-assets');
  assert.strictEqual(c.kind, 'tick');
  assert.deepStrictEqual(c.key, { id: 'M1', sub: null });
  assert.strictEqual(planCheck(['- [ ] M1 parent\n'], 'feature/M1-T21-assets').kind, 'missing');
});

test('readPlan: where, ignored and texts', () => {
  const { readPlan } = require('../lib/plan');
  const repo = repoWith('- [ ] M1 p\n');
  assert.deepStrictEqual(readPlan(repo, CONFIG), { where: 'PLAN.md on main', ignored: false, texts: ['- [ ] M1 p'] });
  assert.deepStrictEqual(readPlan(repo, { git: { base: 'main' }, state: { plan: 'NOPE.md' } }).texts, []);
  const ign = tmpRepo();
  fs.writeFileSync(path.join(ign, '.gitignore'), 'PLAN.md\n');
  fs.writeFileSync(path.join(ign, 'PLAN.md'), '- [ ] M1 p\n');
  execFileSync('git', ['-C', ign, 'add', '.gitignore'], { stdio: 'ignore' });
  execFileSync('git', ['-C', ign, 'commit', '-m', 'ignore'], { stdio: 'ignore' });
  assert.deepStrictEqual(readPlan(ign, CONFIG), { where: 'PLAN.md (not tracked)', ignored: true, texts: ['- [ ] M1 p\n'] });
});

test('planReminder: a marked line is quiet, a marker without open: is not', () => {
  const marked = repoWith('- [ ] M1 p\n  - [ ] T2 (' + MARK + ') b\n    - [ ] T2a sub\n');
  assert.strictEqual(planReminder(marked, CONFIG, 'feature/M1-T2-x'), null);
  const empty = repoWith('- [ ] M1 p\n  - [ ] T2 (merged x; open:) b\n');
  assert.match(planReminder(empty, CONFIG, 'feature/M1-T2-x'), /^PLAN TICK MISSING/);
  const absent = repoWith('- [ ] M1 p\n  - [ ] T2 (merged x) b\n');
  assert.match(planReminder(absent, CONFIG, 'feature/M1-T2-x'), /^PLAN TICK MISSING/);
});

test('planReminder: marker only on origin base is quiet', () => {
  const repo = repoWith('- [ ] M1 p\n  - [ ] T2 b\n');
  const bare = path.join(path.dirname(repo), 'origin.git');
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'ignore' });
  g('remote', 'add', 'origin', bare);
  g('checkout', '-b', 'tmp');
  fs.writeFileSync(path.join(repo, 'PLAN.md'), '- [ ] M1 p\n  - [ ] T2 (' + MARK + ') b\n');
  g('commit', '-am', 'mark');
  g('push', 'origin', 'tmp:main');
  g('fetch', 'origin');
  g('checkout', 'main');
  assert.strictEqual(planReminder(repo, CONFIG, 'feature/M1-T2-x'), null);
});

test('slugifyTask: a marker right after the id is not part of the slug', () => {
  const { parseTaskRef, findLine, slugifyTask } = require('../lib/plan');
  const ref = parseTaskRef('M1-T2');
  const f = findLine('- [ ] M1 p\n  - [ ] T2 (' + MARK + ') Do the thing\n', ref);
  assert.strictEqual(slugifyTask(ref, f.text), 'M1-T2-do-the-thing');
});
