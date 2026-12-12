const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRepo } = require('./helpers');
const { rebuildAnswers } = require('../lib/upgrade-answers');

function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

test('stored answers win for base', () => {
  const repo = tmpRepo();
  const r = rebuildAnswers(repo, { version: 1, goal: { check: 'b' }, state: { templates: { version: '1.0.0', answers: { testCommand: 'a' } } } });
  assert.strictEqual(r.base.testCommand, 'a');
  assert.strictEqual(r.next.testCommand, 'b');
  assert.deepStrictEqual(r.inferred, []);
  assert.deepStrictEqual(r.ambiguous, []);
});

test('infers gate command across a line wrap', () => {
  const repo = tmpRepo();
  put(repo, 'AGENTS.md', '# AGENTS.md\n\nDemo\n\nThe gate for\n   code changes is: `make test`.\n');
  const r = rebuildAnswers(repo, { version: 1, git: {} });
  assert.strictEqual(r.base.testCommand, 'make test');
  assert.ok(r.inferred.some((e) => e.key === 'testCommand' && e.value === 'make test'));
  assert.deepStrictEqual(r.ambiguous, []);
});

test('two different commands are ambiguous', () => {
  const repo = tmpRepo();
  put(repo, 'AGENTS.md', '# AGENTS.md\n\nDemo\n\nThe gate for code changes is: `make test`.\nrun --check "npm test" and --check "{{testCommand}}"\n');
  const r = rebuildAnswers(repo, {});
  assert.deepStrictEqual(r.ambiguous[0], { key: 'testCommand', candidates: ['make test', 'npm test'] });
});

test('no command is ambiguous', () => {
  const repo = tmpRepo();
  const r = rebuildAnswers(repo, {});
  assert.strictEqual(r.ambiguous[0].key, 'testCommand');
  assert.deepStrictEqual(r.ambiguous[0].candidates, []);
});

test('coordination, project, reReviewer, ci', () => {
  const repo = tmpRepo();
  put(repo, 'AGENTS.md', '# AGENTS.md\n\nDemo\n\n## Coordination\n\nThe gate for code changes is: `npm test`.\n');
  put(repo, '.claude/agents/re-reviewer.md', 'x\n');
  put(repo, '.github/workflows/ci.yml', 'jobs:\n  t:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n      - run: npm ci\n      - run: npm test\n');
  const r = rebuildAnswers(repo, {});
  assert.strictEqual(r.base.coordination, true);
  assert.strictEqual(r.base.project, 'Demo');
  assert.strictEqual(r.base.reReviewer, true);
  assert.strictEqual(r.base.ci, true);
  assert.strictEqual(r.base.stack, 'node');
  assert.strictEqual(r.base.preTest, 'npm ci');
});

test('ci not determinable', () => {
  const repo = tmpRepo();
  put(repo, '.github/workflows/ci.yml', 'jobs:\n  t:\n    steps:\n      - run: make\n');
  const r = rebuildAnswers(repo, {});
  assert.strictEqual(r.base.ci, false);
  assert.ok(r.inferred.some((e) => e.key === 'ci' && e.value === false && e.source === 'ci.yml stack not determinable'));
});

test('config without state', () => {
  const repo = tmpRepo();
  const r = rebuildAnswers(repo, { version: 1, git: { mode: 'direct', base: 'trunk' } });
  assert.strictEqual(r.base.mode, 'direct');
  assert.strictEqual(r.next.base, 'trunk');
  assert.strictEqual(r.base.merge, 'human');
});

test('stack comes from config without CI', () => {
  const repo = tmpRepo();
  const r = rebuildAnswers(repo, { version: 1, stack: 'python' });
  assert.strictEqual(r.base.stack, 'python');
  assert.strictEqual(r.next.stack, 'python');
});

test('stack falls back to CI inference for older configs', () => {
  const repo = tmpRepo();
  put(repo, '.github/workflows/ci.yml', 'jobs:\n  t:\n    steps:\n      - uses: actions/setup-python@v5\n      - run: pytest\n');
  const r = rebuildAnswers(repo, { version: 1, git: {} });
  assert.strictEqual(r.next.stack, 'python');
});
