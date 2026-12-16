const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const SKILL = read('skills', 'workflow-init', 'SKILL.md');

function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `missing section ${heading}`);
  const rest = text.slice(start + heading.length + 2);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

function item(body, n) {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => l.startsWith(n + '. '));
  assert.ok(start >= 0, 'missing list item ' + n);
  let end = lines.findIndex((l, i) => i > start && /^[0-9]+[.] /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start, end).join('\n');
}

test('frontmatter has the auto argument hint', () => {
  const fm = SKILL.split('---')[1];
  assert.match(fm, /^argument-hint: "\[auto\]"$/m);
});

test('Auto mode section carries the fixed values', () => {
  const auto = section(SKILL, '## Auto mode');
  for (const s of ['repository folder name', 'inherit', 'plannerModel', 'git init -b main',
    'chore/remontoire-init', 'Never push', 'rmt land', 'rmt doctor',
    'discovered', 'recommended', 'fallback']) {
    assert.ok(auto.includes(s), `Auto mode section lacks: ${s}`);
  }
});

test('auto trigger covers a plain-language request (no argument hint on Antigravity)', () => {
  const auto = section(SKILL, '## Auto mode');
  assert.match(auto, /no questions|recommended defaults/);
});

test('auto mode never overwrites an existing file or commits on the protected base', () => {
  const auto = section(SKILL, '## Auto mode');
  assert.match(auto, /\.claude\/settings\.json/);
  assert.match(auto, /never (edit|overwrit)/i);
  assert.match(auto, /protected/);
});

test('every asking place names its auto behaviour', () => {
  assert.match(section(SKILL, '## Not a git repository'), /auto/);
  const flow = section(SKILL, '## Flow');
  for (const n of [2, 3, 4, 5, 6]) {
    assert.ok(/auto/i.test(item(flow, n)), `Flow step ${n} lacks auto`);
  }
  for (const n of [3, 5]) assert.match(item(section(SKILL, '## Steps'), n), /auto/i, `Steps ${n} lacks auto`);
});

test('the first-commit exception in Steps 5 skips its question in auto mode', () => {
  const five = item(section(SKILL, '## Steps'), 5);
  const at = five.indexOf('except for the first commit');
  assert.ok(at >= 0);
  assert.match(five.slice(at, at + 300), /in auto mode skip this question/);
  assert.match(five, /In auto mode, overriding the questions and offers above/);
});

test('README and CHANGELOG mention auto mode', () => {
  assert.ok(read('README.md').includes('/workflow-init auto'));
  assert.match(read('CHANGELOG.md'), /`\/workflow-init auto`/);
});

test('Steps handle duplicates and render-based conflict integration', () => {
  const three = item(section(SKILL, '## Steps'), 3);
  assert.match(three, /ask the user per item/);
  assert.match(three, /only that hook entry/);
  assert.match(three, /--render/);
  assert.match(three, /only after the user approves/);
  assert.match(three, /In auto mode only list them/);
});

test('discovery prefers documented test wrappers and finds the stack', () => {
  const disc = section(SKILL, '## Discovery (before asking anything)');
  assert.match(disc, /scripts\/\*test\*/);
  assert.match(disc, /CONTRIBUTING/);
  assert.match(disc, /prefer a documented wrapper/);
  assert.match(disc, /`stack`/);
});

test('questions cover stack and preTest and the answers example carries them', () => {
  const q = section(SKILL, '## Questions');
  assert.match(q, /`stack` and `preTest`/);
  assert.match(q, /recommend none/);
  assert.match(item(section(SKILL, '## Steps'), 1), /"stack":"node","preTest":""/);
});

test('host question names every host and the detection dirs', () => {
  for (const s of ['claude', 'antigravity', 'codex', 'cursor', 'copilot', '.codex/', '.cursor/', '.github/copilot-instructions.md', '`hosts`']) {
    assert.ok(SKILL.includes(s), `SKILL.md lacks: ${s}`);
  }
});

test('antigravity models use invoke_subagent tier enum rather than agy models IDs', () => {
  for (const s of ['inherit', 'flash_lite', 'flash', 'pro']) {
    assert.ok(SKILL.includes(s), `SKILL.md lacks Antigravity tier: ${s}`);
  }
  assert.ok(!SKILL.includes('run `agy models`'));
});
