const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const sf = require('../lib/statusfile');

const CAPS = { maxHandoffs: 5, maxDated: 30 };

function body(text) {
  return sf.serialize(sf.parse(text)).split('\n').slice(1);
}

test('parse recognises every legacy handoff form', () => {
  const forms = [
    ['HANDOFF w 2026-12-09: x', 'HANDOFF w 2026-12-09: x'],
    ['HANDOFF w: x', 'HANDOFF w: x'],
    ['HANDOFF 2026-12-09: x', 'HANDOFF 2026-12-09: x'],
    ['HANDOFF 2026-12-09 (w): x', 'HANDOFF 2026-12-09 (w): x'],
    ['HANDOFF 2026-12-09 ~14:00 (claude-t21, autopilot on): x', 'HANDOFF 2026-12-09 ~14:00 (claude-t21, autopilot on): x'],
    ['- HANDOFF w 2026-12-09: x', 'HANDOFF w 2026-12-09: x'],
    ['- HANDOFF w: x', 'HANDOFF w: x'],
    ['- HANDOFF 2026-12-09: x', 'HANDOFF 2026-12-09: x'],
    ['- HANDOFF 2026-12-09 (w): x', 'HANDOFF 2026-12-09 (w): x'],
    ['- HANDOFF 2026-12-09 ~14:00 (claude-t21, autopilot on): x', 'HANDOFF 2026-12-09 ~14:00 (claude-t21, autopilot on): x'],
  ];
  for (const [input, expected] of forms) {
    const model = sf.parse('IN_PROGRESS\n' + input + '\n');
    assert.strictEqual(model.items.length, 1, input);
    assert.strictEqual(model.items[0].kind, 'handoff', input);
    assert.strictEqual(sf.serialize(model), 'IN_PROGRESS\n' + expected + '\n', input);
  }
  const who = sf.parse('IN_PROGRESS\n- HANDOFF 2026-12-09 ~14:00 (claude-t21, autopilot on): x\n').items[0];
  assert.strictEqual(who.who, 'claude-t21');
  assert.strictEqual(who.date, '2026-12-09');
  assert.strictEqual(sf.parse('IN_PROGRESS\nHANDOFF 2026-12-09: x\n').items[0].who, undefined);
});

test('bare date lines are dated, even with HANDOFF in the text', () => {
  const model = sf.parse('IN_PROGRESS\n2026-11-26: HANDOFF usage rate limit\n2026-11-25: plain\n');
  assert.deepStrictEqual(model.items.map((i) => i.kind), ['dated', 'dated']);
  assert.strictEqual(sf.serialize(model), 'IN_PROGRESS\n- 2026-11-26: HANDOFF usage rate limit\n- 2026-11-25: plain\n');
  const loose = sf.parse('IN_PROGRESS\n- 2026-11-24 worker: text\n').items[0];
  assert.strictEqual(loose.kind, 'dated');
  assert.strictEqual(loose.date, '2026-11-24');
});

test('gotchas, headings and placeholders are classified', () => {
  const model = sf.parse('IN_PROGRESS\n\n## Handoff\n(none yet)\n- gotchas: keep\nsomething odd\n');
  assert.deepStrictEqual(model.items.map((i) => i.kind), ['structural', 'structural', 'gotchas', 'unknown']);
  assert.ok(!sf.serialize(model).includes('none yet'));
});

test('continuation lines move with their entry', () => {
  const text = 'IN_PROGRESS\nHANDOFF a 2026-12-01: one\n  more of one\n- 2026-11-01: dated\n  more of dated\n';
  const model = sf.parse(text);
  assert.strictEqual(model.items.length, 2);
  assert.deepStrictEqual(model.items[0].lines, ['HANDOFF a 2026-12-01: one', '  more of one']);
  assert.deepStrictEqual(model.items[1].lines, ['- 2026-11-01: dated', '  more of dated']);
  const moved = sf.retire(model, (i) => i.who === 'a');
  assert.deepStrictEqual(moved, ['HANDOFF a 2026-12-01: one', '  more of one']);
  assert.strictEqual(sf.serialize(model), 'IN_PROGRESS\n- 2026-11-01: dated\n  more of dated\n');
});

test('tag parsed only before the first colon', () => {
  const tagged = sf.parse('IN_PROGRESS\nHANDOFF a 2026-12-09 [feature/x]: fixed [y]: z\n').items[0];
  assert.strictEqual(tagged.tag, 'feature/x');
  assert.strictEqual(tagged.who, 'a');
  assert.strictEqual(tagged.date, '2026-12-09');
  const plain = sf.parse('IN_PROGRESS\nHANDOFF a 2026-12-09: fixed [y]: z\n').items[0];
  assert.strictEqual(plain.tag, undefined);
  assert.strictEqual(plain.lines[0], 'HANDOFF a 2026-12-09: fixed [y]: z');
});

test('same who in two runs is one entry', () => {
  const text = 'IN_PROGRESS\nHANDOFF a 2026-12-01: first\n- 2026-11-30: dated\nHANDOFF b 2026-12-02: other\nHANDOFF a 2026-12-03: second\n';
  const model = sf.parse(text);
  const items = sf.handoffItems(model);
  assert.strictEqual(items.length, 2);
  const a = items.find((i) => i.key === 'a');
  assert.deepStrictEqual(a.lines, ['HANDOFF a 2026-12-01: first', 'HANDOFF a 2026-12-03: second']);
  const replaced = sf.addHandoff(model, { who: 'a', date: '2026-12-09', lines: ['fresh'] });
  assert.deepStrictEqual(replaced, ['HANDOFF a 2026-12-01: first', 'HANDOFF a 2026-12-03: second']);
  assert.strictEqual(sf.handoffItems(model).length, 2);
});

test('crlf input parses like lf and serialises lf', () => {
  const lf = 'IN_PROGRESS\n\n## Handoff\nHANDOFF a 2026-12-01: one\n  cont\n- 2026-11-01: dated\n- Gotchas: g\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.deepStrictEqual(sf.parse(crlf), sf.parse(lf));
  const out = sf.serialize(sf.parse(crlf));
  assert.ok(!out.includes('\r'));
  assert.strictEqual(out, lf);
});

test('empty and line-1-only files parse to no items', () => {
  assert.deepStrictEqual(sf.parse(''), { line1: 'IN_PROGRESS', items: [] });
  assert.deepStrictEqual(sf.parse('ALL_DONE\n'), { line1: 'ALL_DONE', items: [] });
  assert.strictEqual(sf.serialize(sf.parse('ALL_DONE\n')), 'ALL_DONE\n');
  assert.deepStrictEqual(sf.tidy(sf.parse('ALL_DONE\n'), CAPS), []);
  assert.deepStrictEqual(sf.findings(sf.parse(''), CAPS), []);
});

test('applyCaps keeps 5 handoffs and 30 dated, returns the rest oldest-first', () => {
  const lines = ['IN_PROGRESS', '## Handoff'];
  for (let i = 1; i <= 7; i++) lines.push('HANDOFF w' + i + ' 2026-12-0' + i + ': t' + i);
  lines.push('## Recent');
  for (let i = 1; i <= 33; i++) {
    const d = '2026-10-' + String(i).padStart(2, '0');
    lines.push('- ' + d + ': e' + i);
  }
  lines.push('- Gotchas: keep me');
  const model = sf.parse(lines.join('\n') + '\n');
  const moved = sf.applyCaps(model, CAPS);
  assert.deepStrictEqual(moved, [
    'HANDOFF w1 2026-12-01: t1',
    'HANDOFF w2 2026-12-02: t2',
    '- 2026-10-01: e1',
    '- 2026-10-02: e2',
    '- 2026-10-03: e3',
  ]);
  const out = sf.serialize(model).split('\n');
  assert.ok(out.includes('## Handoff'));
  assert.ok(out.includes('## Recent'));
  assert.ok(out.includes('- Gotchas: keep me'));
  assert.strictEqual(out.filter((l) => l.startsWith('HANDOFF')).length, 5);
  assert.strictEqual(out.filter((l) => l.startsWith('- 2026-')).length, 30);
  assert.strictEqual(out[2], 'HANDOFF w7 2026-12-07: t7');
});

test('dated direction kept', () => {
  const oldest = sf.parse('IN_PROGRESS\n- 2026-11-01: a\n- 2026-11-02: b\n- Gotchas: g\n');
  sf.addDated(oldest, '2026-12-09', 'new');
  assert.strictEqual(sf.serialize(oldest), 'IN_PROGRESS\n- 2026-11-01: a\n- 2026-11-02: b\n- 2026-12-09: new\n- Gotchas: g\n');

  const newest = sf.parse('IN_PROGRESS\n- 2026-11-02: b\n- 2026-11-01: a\n- Gotchas: g\n');
  sf.addDated(newest, '2026-12-09', 'new');
  assert.strictEqual(sf.serialize(newest), 'IN_PROGRESS\n- 2026-12-09: new\n- 2026-11-02: b\n- 2026-11-01: a\n- Gotchas: g\n');

  const none = sf.parse('IN_PROGRESS\n\n## Handoff\nHANDOFF a 2026-12-01: x\n');
  sf.addDated(none, '2026-12-09', 'one');
  sf.addDated(none, '2026-12-10', 'two');
  const out = sf.serialize(none).split('\n');
  assert.ok(out.indexOf('- 2026-12-10: two') < out.indexOf('- 2026-12-09: one'));
  assert.ok(out.indexOf('HANDOFF a 2026-12-01: x') < out.indexOf('- 2026-12-10: two'));
});

test('dated cap trims the oldest end in either direction', () => {
  const asc = sf.parse('IN_PROGRESS\n- 2026-11-01: a\n- 2026-11-02: b\n- 2026-11-03: c\n');
  assert.deepStrictEqual(sf.applyCaps(asc, { maxHandoffs: 5, maxDated: 2 }), ['- 2026-11-01: a']);
  const desc = sf.parse('IN_PROGRESS\n- 2026-11-03: c\n- 2026-11-02: b\n- 2026-11-01: a\n');
  assert.deepStrictEqual(sf.applyCaps(desc, { maxHandoffs: 5, maxDated: 2 }), ['- 2026-11-01: a']);
});

test('tidy archives unknown lines and returns them', () => {
  const text = 'IN_PROGRESS\nRESOLVED: thing\n  detail\n- 2026-11-01: a\n- Gotchas: g\n';
  const kept = sf.parse(text);
  assert.deepStrictEqual(sf.applyCaps(kept, CAPS), []);
  assert.ok(sf.serialize(kept).includes('RESOLVED: thing'));
  const model = sf.parse(text);
  assert.deepStrictEqual(sf.tidy(model, CAPS), ['RESOLVED: thing', '  detail']);
  assert.strictEqual(sf.serialize(model), 'IN_PROGRESS\n- 2026-11-01: a\n- Gotchas: g\n');
});

test('findings empty for a canonical file, lists each problem otherwise', () => {
  const clean = 'IN_PROGRESS\n\n## Handoff\nHANDOFF a 2026-12-01 [feature/x]: one\n- 2026-11-01: dated\n- Gotchas: g\n';
  assert.deepStrictEqual(sf.findings(sf.parse(clean), CAPS), []);

  const lines = ['IN_PROGRESS', '- HANDOFF a 2026-12-01: legacy', 'note line'];
  for (let i = 1; i <= 6; i++) lines.push('HANDOFF h' + i + ' 2026-12-0' + i + ': t');
  for (let i = 1; i <= 32; i++) lines.push('- 2026-10-' + String(i).padStart(2, '0') + ': e');
  const found = sf.findings(sf.parse(lines.join('\n') + '\n'), CAPS);
  assert.deepStrictEqual(found, [
    '2 handoffs over the cap of 5',
    '2 dated lines over the cap of 30',
    '1 legacy handoff lines',
    '1 unknown lines',
  ]);
});

test('normalizeHandoffLine builds the canonical line', () => {
  assert.strictEqual(sf.normalizeHandoffLine('w', '2026-12-09', undefined, 'text: [x]'), 'HANDOFF w 2026-12-09: text: [x]');
  assert.strictEqual(sf.normalizeHandoffLine('w', '2026-12-09', 'feature/x', 'text'), 'HANDOFF w 2026-12-09 [feature/x]: text');
});

test('addHandoff inserts the new entry as newest under the heading', () => {
  const model = sf.parse('IN_PROGRESS\n\n## Handoff\nHANDOFF a 2026-12-09: old\n- 2026-11-01: d\n');
  const replaced = sf.addHandoff(model, { who: 'b', date: '2026-12-09', tag: 'feature/y', lines: ['l1', 'l2'] });
  assert.deepStrictEqual(replaced, []);
  assert.strictEqual(
    sf.serialize(model),
    'IN_PROGRESS\n\n## Handoff\nHANDOFF b 2026-12-09 [feature/y]: l1\nHANDOFF b 2026-12-09 [feature/y]: l2\nHANDOFF a 2026-12-09: old\n- 2026-11-01: d\n'
  );
});

test('handoffItems orders by date then position, undated by position', () => {
  const model = sf.parse('IN_PROGRESS\nHANDOFF u: undated top\nHANDOFF a 2026-12-05: mid\nHANDOFF b 2026-12-07: newer\nHANDOFF c 2026-12-05: same date lower\n');
  assert.deepStrictEqual(sf.handoffItems(model).map((i) => i.key), ['b', 'u', 'a', 'c']);
});

test('conservation', () => {
  const original = fs.readFileSync(path.join(__dirname, 'fixtures', 'status-messy.md'), 'utf8');
  const origLines = original.split('\n').slice(1).filter((l) => l.trim() !== '' && !/^\s*\(none yet\)\s*$/i.test(l));
  const model = sf.parse(original);
  const moved = sf.tidy(model, CAPS);
  const out = sf.serialize(model);
  assert.strictEqual(out.split('\n')[0], 'IN_PROGRESS');
  const normalise = (l) => {
    if (/^\s/.test(l)) return l;
    if (/^-\s+HANDOFF/.test(l)) return l.replace(/^-\s+/, '');
    if (/^\d{4}-\d{2}-\d{2}/.test(l)) return '- ' + l;
    return l;
  };
  const afterLines = [...out.split('\n').slice(1), ...moved].filter((l) => l.trim() !== '');
  assert.deepStrictEqual(afterLines.map(normalise).sort(), origLines.map(normalise).sort());
  const outLines = out.split('\n');
  const handoffEntries = sf.handoffItems(sf.parse(out));
  assert.ok(handoffEntries.length <= 5);
  assert.ok(outLines.filter((l) => /^- \d{4}-\d{2}-\d{2}/.test(l)).length <= 30);
  assert.ok(outLines.some((l) => l.startsWith('- Gotchas:')));
  assert.deepStrictEqual(sf.findings(sf.parse(out), CAPS), []);
  assert.deepStrictEqual(sf.tidy(sf.parse(out), CAPS), []);
  assert.strictEqual(sf.serialize(sf.parse(out)), out);
});

test('serialize is idempotent for a canonical file', () => {
  assert.deepStrictEqual(body('IN_PROGRESS\n## Handoff\nHANDOFF a 2026-12-01: x\n'), ['## Handoff', 'HANDOFF a 2026-12-01: x', '']);
});

test('findings flags shape problems tidy would fix and stays quiet for canonical files', () => {
  const bare = 'IN_PROGRESS\n2026-11-01: dated\n';
  assert.deepStrictEqual(sf.findings(sf.parse(bare), CAPS), ['not in canonical shape']);
  const outside = 'IN_PROGRESS\n\n## Handoff\n- 2026-11-01: dated\n\nHANDOFF a 2026-12-01: one\n';
  assert.deepStrictEqual(sf.findings(sf.parse(outside), CAPS), ['not in canonical shape']);
  const split = 'IN_PROGRESS\n- 2026-11-01: a\n- Gotchas: g\n- 2026-10-01: b\n';
  assert.deepStrictEqual(sf.findings(sf.parse(split), CAPS), ['not in canonical shape']);
  const placeholder = 'IN_PROGRESS\n\n## Handoff\n(none yet)\n- 2026-11-01: a\n- Gotchas: g\n';
  assert.deepStrictEqual(sf.findings(sf.parse(placeholder), CAPS), []);
  assert.deepStrictEqual(sf.findings(sf.parse(sf.serialize(sf.parse(bare))), CAPS), []);
  assert.deepStrictEqual(sf.findings(sf.parse('IN_PROGRESS\r\n- 2026-11-01: a\r\n'), CAPS), []);
});

test('datedDirection tolerates equal dates and one misordered line', () => {
  const add = (text) => {
    const model = sf.parse(text);
    sf.addDated(model, '2026-12-09', 'new');
    return sf.serialize(model).split('\n').filter((l) => l.startsWith('- 2026'));
  };
  assert.strictEqual(add('IN_PROGRESS\n- 2026-11-01: a\n- 2026-11-01: b\n- 2026-11-03: c\n').pop(), '- 2026-12-09: new');
  assert.strictEqual(add('IN_PROGRESS\n- 2026-11-01: a\n- 2026-11-05: b\n- 2026-11-03: c\n- 2026-11-06: d\n- 2026-11-07: e\n').pop(), '- 2026-12-09: new');
  assert.strictEqual(add('IN_PROGRESS\n- 2026-11-01: a\n- 2026-11-01: b\n')[0], '- 2026-12-09: new');
  assert.strictEqual(add('IN_PROGRESS\n- 2026-11-03: a\n- 2026-11-01: b\n')[0], '- 2026-12-09: new');
});
