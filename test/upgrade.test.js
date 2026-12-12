const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRepo, runRmt } = require('./helpers');
const { historyFor } = require('../lib/history');
const { render, renderContext, renderHash } = require('../lib/init');
const { pickBase, mergeFile, planUpgrade } = require('../lib/upgrade');

const ANSWERS = { project: 'Demo project', testCommand: 'npm test', mode: 'pr', base: 'main', merge: 'human', coordination: true, plannerModel: 'opus', workerModel: 'sonnet', ci: true, docsOnProtected: false };

function oldAgents(repo) {
  const h = historyFor('AGENTS.md');
  return render(h[0].content, renderContext(repo, ANSWERS));
}

test('pickBase exact by stored hash', () => {
  const repo = tmpRepo();
  const h = historyFor('AGENTS.md');
  const older = render(h[2].content, renderContext(repo, ANSWERS));
  const r = pickBase(repo, 'AGENTS.md', older + 'extra\n', ANSWERS, renderHash(older));
  assert.strictEqual(r.match, 'exact');
  assert.strictEqual(r.commit, h[2].commit);
  assert.strictEqual(r.content, older);
});

test('pickBase closest', () => {
  const repo = tmpRepo();
  const h = historyFor('AGENTS.md');
  const idx = h.findIndex((e, i) => i > 0 && e.content !== h[i - 1].content && e.content !== h[i + 1]?.content);
  const older = render(h[idx].content, renderContext(repo, ANSWERS));
  const r = pickBase(repo, 'AGENTS.md', older + 'project line\n', ANSWERS);
  assert.strictEqual(r.match, 'closest');
  assert.strictEqual(r.diffLines, 1);
  assert.strictEqual(r.commit, h[idx].commit);
});

test('mergeFile keeps project edit and takes template change', () => {
  const r = mergeFile('a\nb\nc\nproject\n', 'a\nb\nc\n', 'A\nb\nc\n');
  assert.strictEqual(r.state, 'merged');
  assert.strictEqual(r.text, 'A\nb\nc\nproject\n');
});

test('mergeFile untouched', () => {
  const r = mergeFile('a\n', 'a\n', 'b\n');
  assert.strictEqual(r.state, 'update');
  assert.strictEqual(r.text, 'b\n');
});

test('mergeFile conflict', () => {
  const r = mergeFile('y\n', 'x\n', 'z\n');
  assert.strictEqual(r.state, 'conflict');
  assert.match(r.text, /<<<<<<</);
});

test('mergeFile CRLF file', () => {
  const r = mergeFile('a\r\nb\r\nc\r\nproject\r\n', 'a\nb\nc\n', 'A\nb\nc\n');
  assert.strictEqual(r.state, 'merged');
  assert.strictEqual(r.text, 'A\r\nb\r\nc\r\nproject\r\n');
});

function initRepo(extra = {}) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, goal: { check: 'npm test' }, coord: { enabled: true }, ...extra }));
  return repo;
}

test('planUpgrade old repo', () => {
  const repo = initRepo();
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), oldAgents(repo).replace(/^.*\n.*\n.*\n/, '# AGENTS.md\n\nDemo project\n') + 'Project line.\n');
  const p = planUpgrade(repo);
  const f = p.files.find((x) => x.path === 'AGENTS.md');
  assert.ok(['merged', 'update', 'conflict'].includes(f.state));
  assert.match(f.text, /Project line\./);
  const data = p.files.filter((x) => x.path === 'STATUS.md' || x.path === 'PLAN.md');
  assert.ok(data.every((x) => x.state === 'create' && x.hash === undefined));
});

test('planUpgrade missing template', () => {
  const repo = tmpRepo();
  const file = path.join(path.dirname(repo), 'answers.json');
  fs.writeFileSync(file, JSON.stringify(ANSWERS));
  runRmt(['init', file, '--apply'], { cwd: repo });
  fs.rmSync(path.join(repo, 'docs', 'specs', '_TEMPLATE.md'));
  const p = planUpgrade(repo);
  const f = p.files.find((x) => x.path === 'docs/specs/_TEMPLATE.md');
  assert.strictEqual(f.state, 'create');
  assert.ok(f.text && f.hash);
});

test('planUpgrade current repo', () => {
  const repo = tmpRepo();
  const file = path.join(path.dirname(repo), 'answers.json');
  fs.writeFileSync(file, JSON.stringify(ANSWERS));
  runRmt(['init', file, '--apply'], { cwd: repo });
  const p = planUpgrade(repo);
  assert.ok(p.files.length > 3);
  assert.ok(p.files.every((x) => x.state === 'unchanged'), JSON.stringify(p.files.filter((x) => x.state !== 'unchanged').map((x) => [x.path, x.state])));
});

test('planUpgrade requires init', () => {
  assert.throws(() => planUpgrade(tmpRepo()), /workflow-init/);
});

test('planUpgrade keeps the python note without CI', () => {
  const repo = tmpRepo();
  const file = path.join(path.dirname(repo), 'answers.json');
  fs.writeFileSync(file, JSON.stringify({ ...ANSWERS, stack: 'python', ci: false }));
  runRmt(['init', file, '--apply'], { cwd: repo });
  const cfgFile = path.join(repo, '.remontoire.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.strictEqual(cfg.stack, 'python');
  delete cfg.state.templates.answers;
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
  const p = planUpgrade(repo);
  const f = p.files.find((x) => x.path === 'docs/AGENT_CONTEXT.md');
  assert.strictEqual(f.state, 'unchanged');
  assert.strictEqual(p.answers.next.stack, 'python');
});

test('planUpgrade follows state.private: exclude lines planned and applied, rules rendered private', () => {
  const repo = initRepo({ state: { private: true } });
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), oldAgents(repo));
  const p = planUpgrade(repo);
  assert.ok(p.initPlan.privateMissing.includes('/PLAN.md'));
  assert.match(p.files.find((x) => x.path === 'AGENTS.md').text, /not tracked \(`state\.private`\)/);
  require('../lib/init').applyExtras(repo, p.initPlan, p.answers.next);
  assert.match(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /^\/docs\/specs\/$/m);
  const off = planUpgrade(initRepo());
  assert.deepStrictEqual(off.initPlan.privateMissing, []);
});
