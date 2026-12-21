const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { BLANK } = require('./hook-helpers');

function setup() {
  const repo = tmpRepo();
  const dir = path.join(tmpRoot(), 'ap');
  fs.mkdirSync(dir);
  const git = (args, date) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore', env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } });
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1 }));
  fs.writeFileSync(path.join(repo, 'STATUS.md'), 'IN_PROGRESS\n');
  fs.writeFileSync(path.join(repo, 'QUESTIONS.md'), '# QUESTIONS\n\n## Open\n- Which region?\n  more detail\n\n## Answered\n- Old one\n');
  fs.writeFileSync(path.join(repo, 'PLAN.md'), '- [x] T1 first\n- [ ] T2 second\n- [ ] T3 third\n');
  git(['add', '-A']);
  const old = new Date(Date.now() - 3 * 86400000).toISOString();
  git(['commit', '--amend', '-m', 'old work', '--date', old], old);
  fs.writeFileSync(path.join(repo, 'PLAN.md'), '- [x] T1 first\n- [x] T2 second\n- [ ] T3 third\n');
  git(['commit', '-am', 'new work']);
  const rmt = (args) => runRmt(['report', ...args], { cwd: repo, env: { ...BLANK, AUTOPILOT_DIR: dir, RMT_USAGE_JSON: JSON.stringify({ five_hour: { utilization: 12 } }) } });
  return { repo, dir, rmt };
}

test('report: events of this repo, commits, plan ticks, open questions and usage', () => {
  const { repo, dir, rmt } = setup();
  const main = fs.realpathSync.native(repo);
  const ev = (o) => JSON.stringify({ at: new Date().toISOString(), sid: 's1', repo: main, ...o }) + '\n';
  fs.writeFileSync(
    path.join(dir, 's1.events.jsonl'),
    ev({ ev: 'wake' }) + 'broken\n' + ev({ ev: 'error', error: 'server_error' }) + ev({ ev: 'stalled', repo: main + '-other' }) + ev({ ev: 'notify', reason: 'goal', at: new Date(Date.now() - 2 * 86400000).toISOString() })
  );
  const r = rmt([]);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^status: IN_PROGRESS$/m);
  assert.match(r.stdout, /^sessions: 2 events\n.* s1 woken by autopilot\n.* s1 turn ended on an API error: server_error$/m);
  assert.match(r.stdout, /^commits: 1\n {2}[0-9a-f]+ new work$/m);
  assert.match(r.stdout, /^plan: 1 ticked, 1 open\n {2}T2 second$/m);
  assert.match(r.stdout, /^questions: 1 open\n {2}- Which region\?$/m);
  assert.match(r.stdout, /^5h: 12%$/m);
});

test('report: finds events logged through another path to the same repo', () => {
  const { repo, dir, rmt } = setup();
  const link = path.join(tmpRoot(), 'link');
  fs.symlinkSync(repo, link, 'junction');
  execFileSync('node', ['-e', 'require(process.argv[1]).log(process.argv[2], "s1", "wake")', path.resolve(__dirname, '..', 'lib', 'events.js'), link], { env: { ...process.env, AUTOPILOT_DIR: dir } });
  assert.match(rmt([]).stdout, /^sessions: 1 event$/m);
});

test('report: --since widens the period and rejects a bad value', () => {
  const { rmt } = setup();
  const r = rmt(['--since', '7d']);
  assert.match(r.stdout, /^commits: 2$/m);
  assert.match(r.stdout, /^plan: 2 ticked, 1 open$/m);
  for (const bad of [['--since', 'soon'], ['--since'], ['7d']]) assert.strictEqual(rmt(bad).code, 1, bad.join(' '));
});

test('report: outside a repo', () => {
  assert.strictEqual(runRmt(['report'], { cwd: tmpRoot() }).code, 1);
});
