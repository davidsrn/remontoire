const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRepo, tmpRoot } = require('./helpers');
const sf = require('../lib/statusfile');
const { pickStale, isLive, supersede, readState, briefLines } = require('../lib/supersede');

const keys = (items) => items.map((i) => i.key);

function model(lines) {
  return sf.parse(['IN_PROGRESS', ...lines].join('\n') + '\n');
}

test('pickStale archives untagged handoffs of other sessions', () => {
  const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF b 2026-12-02 [feature/b]: y', 'HANDOFF me 2026-12-03: z']);
  const r = pickStale(m, { who: 'me', isLive: () => false });
  assert.deepStrictEqual(keys(r.stale), ['a']);
  assert.deepStrictEqual(r.keptLive, []);
});

test('pickStale keeps live sessions', () => {
  const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF b 2026-12-02 [feature/b]: y', 'HANDOFF me 2026-12-03: z']);
  const r = pickStale(m, { who: 'me', isLive: (n) => n === 'a' });
  assert.deepStrictEqual(keys(r.stale), []);
  assert.deepStrictEqual(keys(r.keptLive), ['a']);
});

test('pickStale archives legacy handoffs without who', () => {
  const m = model(['HANDOFF 2026-11-20: old']);
  const r = pickStale(m, { who: 'me', isLive: () => false });
  assert.strictEqual(r.stale.length, 1);
});

test('pickStale moves a multi-line handoff as one item', () => {
  const m = model(['HANDOFF a 2026-12-01: first', 'HANDOFF a 2026-12-01: second']);
  const r = pickStale(m, { who: 'me', isLive: () => false });
  assert.strictEqual(r.stale.length, 1);
  assert.strictEqual(r.stale[0].lines.length, 2);
});

test('isLive is false without a coord dir', () => {
  const repo = tmpRepo();
  const prev = process.env.COORD_DIR;
  process.env.COORD_DIR = path.join(tmpRoot(), 'nope');
  try {
    assert.strictEqual(isLive(repo, 'a'), false);
  } finally {
    if (prev === undefined) delete process.env.COORD_DIR;
    else process.env.COORD_DIR = prev;
  }
});

test('isLive is true for a fresh session file and false for a stale one', () => {
  const repo = tmpRepo();
  const coordDir = path.join(tmpRoot(), 'coord');
  fs.mkdirSync(path.join(coordDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(coordDir, 'sessions', 'a'), 'x\n');
  fs.writeFileSync(path.join(coordDir, 'sessions', 'b'), 'x\n');
  const old = new Date(Date.now() - 1000 * 3600 * 1000);
  fs.utimesSync(path.join(coordDir, 'sessions', 'b'), old, old);
  const prev = process.env.COORD_DIR;
  process.env.COORD_DIR = coordDir;
  try {
    assert.strictEqual(isLive(repo, 'a'), true);
    assert.strictEqual(isLive(repo, 'b'), false);
  } finally {
    if (prev === undefined) delete process.env.COORD_DIR;
    else process.env.COORD_DIR = prev;
  }
});

test('supersede writes state and honours the opt-out', () => {
  const repo = tmpRepo();
  const coordDir = path.join(tmpRoot(), 'coord');
  const prev = process.env.COORD_DIR;
  process.env.COORD_DIR = coordDir;
  try {
    const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']);
    const r = supersede(m, { mainRoot: repo, config: { state: { supersedeHandoffs: true } }, who: 'me' });
    assert.deepStrictEqual(r.archived, ['a']);
    assert.strictEqual(r.moved.length, 1);
    assert.doesNotMatch(sf.serialize(m), /HANDOFF a /);
    const state = JSON.parse(fs.readFileSync(path.join(coordDir, 'handoffs.json'), 'utf8'));
    assert.strictEqual(state.archived[0].name, 'a');
    assert.strictEqual(state.archived[0].date, '2026-12-01');
    assert.deepStrictEqual(readState(repo).archived, state.archived);

    const off = path.join(tmpRoot(), 'coord2');
    process.env.COORD_DIR = off;
    const m2 = model(['HANDOFF a 2026-12-01: x']);
    const r2 = supersede(m2, { mainRoot: repo, config: { state: { supersedeHandoffs: false } }, who: 'me' });
    assert.deepStrictEqual(r2, { moved: [], archived: [] });
    assert.ok(!fs.existsSync(path.join(off, 'handoffs.json')));
    assert.match(sf.serialize(m2), /HANDOFF a /);
  } finally {
    if (prev === undefined) delete process.env.COORD_DIR;
    else process.env.COORD_DIR = prev;
  }
});

function withEnv(vars, fn) {
  const prev = {};
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k];
    process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

function askSetup() {
  const repo = tmpRepo();
  const T = tmpRoot();
  const coordDir = path.join(T, 'coord');
  const bc = path.join(T, 'bc');
  fs.mkdirSync(path.join(coordDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(coordDir, 'sessions', 'a'), 'x\n');
  const config = { state: { supersedeHandoffs: true } };
  const files = () => (fs.existsSync(bc) ? fs.readdirSync(bc).filter((f) => /^\d+\.json$/.test(f)) : []);
  return { repo, coordDir, bc, config, files, env: { COORD_DIR: coordDir, BROADCAST_DIR: bc } };
}

test('supersede asks a live session once', () => {
  const s = askSetup();
  withEnv(s.env, () => {
    const m = model(['HANDOFF a 2026-12-01: parked at step 3', 'HANDOFF me 2026-12-03: z']);
    const r = supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    assert.deepStrictEqual(r.archived, []);
    assert.match(sf.serialize(m), /HANDOFF a /);
    assert.strictEqual(s.files().length, 1);
    const b = JSON.parse(fs.readFileSync(path.join(s.bc, s.files()[0]), 'utf8'));
    assert.strictEqual(b.to, 'a');
    assert.strictEqual(b.cmd, 'ask');
    assert.match(b.text, /parked at step 3/);
    const st = readState(s.repo);
    assert.strictEqual(st.asked['a|2026-12-01'].id, b.id);
    supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    assert.strictEqual(s.files().length, 1);
  });
});

test('supersede keeps on a keep ack', () => {
  const s = askSetup();
  withEnv(s.env, () => {
    const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']);
    supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    const id = readState(s.repo).asked['a|2026-12-01'].id;
    fs.mkdirSync(path.join(s.bc, id + '.acks'), { recursive: true });
    fs.writeFileSync(path.join(s.bc, id + '.acks', 'a.txt'), 'keep\n');
    fs.rmSync(path.join(s.coordDir, 'sessions', 'a'));
    const r = supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    assert.deepStrictEqual(r.archived, []);
    assert.match(sf.serialize(m), /HANDOFF a /);
    assert.strictEqual(s.files().length, 1);
  });
});

test('supersede archives after an unanswered ask once the session is gone', () => {
  const s = askSetup();
  withEnv(s.env, () => {
    const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']);
    supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    fs.rmSync(path.join(s.coordDir, 'sessions', 'a'));
    const r = supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    assert.deepStrictEqual(r.archived, ['a']);
    assert.doesNotMatch(sf.serialize(m), /HANDOFF a /);
    assert.strictEqual(s.files().length, 1);
  });
});

test('supersede does not ask when the opt-out is set and survives a failed send', () => {
  const s = askSetup();
  withEnv(s.env, () => {
    const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']);
    supersede(m, { mainRoot: s.repo, config: { state: { supersedeHandoffs: false } }, who: 'me' });
    assert.strictEqual(s.files().length, 0);
    fs.writeFileSync(s.bc, 'not a dir');
    const r = supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    assert.deepStrictEqual(r.archived, []);
    assert.strictEqual((readState(s.repo).asked || {})['a|2026-12-01'], undefined);
  });
});

const DAY = 24 * 3600 * 1000;

test('briefLines reports a recent archive', () => {
  const repo = tmpRepo();
  const coordDir = path.join(tmpRoot(), 'coord');
  withEnv({ COORD_DIR: coordDir }, () => {
    const config = { state: { supersedeHandoffs: true }, git: { idleBranchDays: 7 } };
    const now = Date.parse('2026-12-16T10:00:00Z');
    const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF b 2026-12-02: y', 'HANDOFF me 2026-12-03: z']);
    supersede(m, { mainRoot: repo, config, who: 'me', now });
    const empty = model(['HANDOFF me 2026-12-03: z']);
    assert.deepStrictEqual(briefLines(repo, config, empty, now), ['Archived 2 old handoffs on 2026-12-16: b, a (bring one back with rmt handoff --restore <name>)']);
    assert.deepStrictEqual(briefLines(repo, config, empty, now + 4 * DAY), []);
    assert.deepStrictEqual(briefLines(repo, { state: { supersedeHandoffs: false }, git: { idleBranchDays: 7 } }, empty, now), []);
  });
});

test('briefLines names both batches of two supersedes within the window', () => {
  const repo = tmpRepo();
  const coordDir = path.join(tmpRoot(), 'coord');
  withEnv({ COORD_DIR: coordDir }, () => {
    const config = { state: { supersedeHandoffs: true }, git: { idleBranchDays: 7 } };
    const now = Date.parse('2026-12-16T10:00:00Z');
    supersede(model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']), { mainRoot: repo, config, who: 'me', now });
    supersede(model(['HANDOFF b 2026-12-02: y', 'HANDOFF me 2026-12-03: z']), { mainRoot: repo, config, who: 'me', now: now + DAY });
    const st = readState(repo);
    assert.deepStrictEqual(st.archived.map((a) => a.name), ['a', 'b']);
    assert.strictEqual(st.at, new Date(now + DAY).toISOString());
    const lines = briefLines(repo, config, model(['HANDOFF me 2026-12-03: z']), now + DAY);
    assert.match(lines[0], /^Archived 2 old handoffs on 2026-12-17: a, b /);
    supersede(model(['HANDOFF c 2026-12-02: y', 'HANDOFF me 2026-12-03: z']), { mainRoot: repo, config, who: 'me', now: now + 6 * DAY });
    assert.deepStrictEqual(readState(repo).archived.map((a) => a.name), ['c']);
  });
});

test('briefLines prints a repeated name once', () => {
  const repo = tmpRepo();
  const coordDir = path.join(tmpRoot(), 'coord');
  withEnv({ COORD_DIR: coordDir }, () => {
    const config = { state: { supersedeHandoffs: true }, git: { idleBranchDays: 7 } };
    const now = Date.parse('2026-12-16T10:00:00Z');
    supersede(model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']), { mainRoot: repo, config, who: 'me', now });
    supersede(model(['HANDOFF a 2026-12-02: x', 'HANDOFF me 2026-12-03: z']), { mainRoot: repo, config, who: 'me', now: now + DAY });
    const lines = briefLines(repo, config, model(['HANDOFF me 2026-12-03: z']), now + DAY);
    assert.match(lines[0], /^Archived 1 old handoff on 2026-12-17: a \(/);
  });
});

test('briefLines lists old handoffs of live sessions', () => {
  const s = askSetup();
  withEnv(s.env, () => {
    const now = Date.now();
    const old = new Date(now - 10 * DAY).toISOString().slice(0, 10);
    const m = model(['HANDOFF a ' + old + ': parked', 'HANDOFF me ' + new Date(now).toISOString().slice(0, 10) + ': z']);
    const config = { state: { supersedeHandoffs: true }, git: { idleBranchDays: 7 } };
    assert.deepStrictEqual(briefLines(s.repo, config, m, now), ['Handoffs older than 7 days from live sessions: a']);
    supersede(m, { mainRoot: s.repo, config, who: 'me', now });
    assert.deepStrictEqual(briefLines(s.repo, config, m, now), ['Handoffs older than 7 days from live sessions: a (asked)']);
    assert.deepStrictEqual(briefLines(s.repo, { ...config, git: { idleBranchDays: 0 } }, m, now), []);
  });
});

test('supersede accepts a keep ack in any case with trailing words', () => {
  const s = askSetup();
  withEnv(s.env, () => {
    const m = model(['HANDOFF a 2026-12-01: x', 'HANDOFF me 2026-12-03: z']);
    supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    const id = readState(s.repo).asked['a|2026-12-01'].id;
    fs.mkdirSync(path.join(s.bc, id + '.acks'), { recursive: true });
    fs.writeFileSync(path.join(s.bc, id + '.acks', 'a.txt'), 'Keep - still on it\n');
    fs.rmSync(path.join(s.coordDir, 'sessions', 'a'));
    const r = supersede(m, { mainRoot: s.repo, config: s.config, who: 'me' });
    assert.deepStrictEqual(r.archived, []);
    assert.match(sf.serialize(m), /HANDOFF a /);
  });
});
