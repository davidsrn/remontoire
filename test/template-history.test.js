const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { historyFor, templatePaths } = require('../lib/history');

const TEMPLATES = path.join(__dirname, '..', 'skills', 'workflow-init', 'templates');
const lf = (s) => s.replace(/\r\n/g, '\n');

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out;
}

test('bundle covers every template', () => {
  assert.deepStrictEqual(templatePaths().sort(), walk(TEMPLATES).sort());
});

test('last entry equals the working tree', () => {
  for (const p of templatePaths()) {
    const h = historyFor(p);
    const disk = fs.readFileSync(path.join(TEMPLATES, p), 'utf8');
    assert.strictEqual(lf(h[h.length - 1].content), lf(disk), `stale template history: run node scripts/build-template-history.js (${p})`);
  }
});

test('entries are distinct and dated', () => {
  for (const p of templatePaths()) {
    const h = historyFor(p);
    assert.strictEqual(new Set(h.map((e) => e.content)).size, h.length, p);
    for (const e of h) assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.ok(historyFor('AGENTS.md').length >= 20);
});

test('unknown path', () => {
  assert.deepStrictEqual(historyFor('nope.md'), []);
});
