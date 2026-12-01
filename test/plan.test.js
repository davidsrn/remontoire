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
  assert.strictEqual(planReminder(only10, CONFIG, 'feature/M21.62-T1-x'), null);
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
