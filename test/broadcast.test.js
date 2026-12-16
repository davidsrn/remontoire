const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, runRmt } = require('./helpers');

function setup() {
  const T = tmpRoot();
  const coord = path.join(T, 'coord');
  fs.mkdirSync(path.join(coord, 'sessions'), { recursive: true });
  const env = { COORD_DIR: coord, BROADCAST_DIR: path.join(T, 'bc'), BROADCAST_POLL_SECONDS: '1' };
  const rmt = (args, extra = {}) => runRmt(['broadcast', ...args], { cwd: T, env: { ...env, ...extra } });
  const lastId = () =>
    fs
      .readdirSync(env.BROADCAST_DIR)
      .filter((f) => /^\d+\.json$/.test(f))
      .map((f) => f.replace('.json', ''))
      .pop();
  return { T, coord, env, rmt, lastId };
}

test('byebye text says rmt coord, not scripts/coord.sh', () => {
  const { T, env } = setup();
  const { message } = require('../lib/broadcast');
  const m = message({ id: 1, cmd: 'byebye', minutes: 10, text: '' }, false, T);
  assert.match(m, /rmt handoff "<summary>"/);
  assert.match(m, /rmt handoff --done "<summary>"/);
  assert.match(m, /rmt coord bye/);
  assert.match(m, /rmt autopilot off/);
  assert.match(m, /rmt broadcast ack 1/);
  assert.doesNotMatch(m, /scripts\//);
  assert.doesNotMatch(m, /node scripts/);
  assert.ok(env);
});

test('byebye handoff names the configured base branch and path staging', () => {
  const repo = require('./helpers').tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { base: 'develop' } }));
  const { message } = require('../lib/broadcast');
  const m = message({ id: 2, cmd: 'byebye', minutes: 10, text: '' }, false, repo);
  assert.match(m, /commits when allowed\), then push the branch it committed to/);
  assert.match(m, /never task work on develop/);
  assert.match(m, /instead of editing STATUS\.md/);
  assert.doesNotMatch(m, /undefined/);
});

test('byebye in local mode never mentions push', () => {
  const repo = require('./helpers').tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'local' } }));
  const { message } = require('../lib/broadcast');
  const m = message({ id: 3, cmd: 'byebye', minutes: 10, text: '' }, false, repo);
  assert.doesNotMatch(m, /push/);
  assert.match(m, /rmt handoff/);
  const pr = message({ id: 4, cmd: 'byebye', minutes: 10, text: '' }, false, require('./helpers').tmpRepo());
  assert.match(pr, /push the branch to origin/);
  assert.match(pr, /branch pushed/);
});

test('status shows ack', () => {
  const { rmt, lastId } = setup();
  rmt(['byebye', '10']);
  rmt(['ack', lastId(), 'done'], { COORD_WHO: 'tester' });
  assert.match(rmt(['status']).stdout, /acked {3}tester: done/);
});

test('halted after byebye, resume clears halted', () => {
  const { rmt } = setup();
  rmt(['byebye', '10']);
  assert.strictEqual(rmt(['halted']).code, 0);
  rmt(['resume']);
  assert.strictEqual(rmt(['halted']).code, 1);
});

test('byebye wait: missing at deadline, safe once all acked', () => {
  const { coord, rmt, lastId } = setup();
  fs.writeFileSync(path.join(coord, 'sessions', 'tester'), 'tester | t\n');
  fs.writeFileSync(path.join(coord, 'sessions', 'other'), 'other | o\n');
  rmt(['byebye', '1']);
  const id = lastId();
  rmt(['ack', id, 'handoff written'], { COORD_WHO: 'tester' });
  const r1 = rmt(['status', '--wait', '2']);
  assert.match(r1.stdout, /still missing: other/);
  assert.strictEqual(r1.code, 2);
  rmt(['ack', id, 'branch pushed'], { COORD_WHO: 'other' });
  const r2 = rmt(['status', '--wait', '2']);
  assert.match(r2.stdout, /safe to shut down/);
  assert.strictEqual(r2.code, 0);
});

test('welcome: prompt per acked session, with handoff', () => {
  const { T, coord, rmt, lastId } = setup();
  fs.writeFileSync(path.join(coord, 'sessions', 'tester'), 'tester | t\n');
  rmt(['byebye', '1']);
  rmt(['ack', lastId(), 'handoff written'], { COORD_WHO: 'tester' });
  fs.writeFileSync(path.join(T, 'STATUS.md'), 'IN_PROGRESS\nHANDOFF 2026-11-24 (tester): parked at step 3\n');
  const out = rmt(['welcome']).stdout;
  assert.match(out, /resuming session tester/);
  assert.match(out, /parked at step 3/);
  assert.match(out, /rmt coord status/);
  assert.doesNotMatch(out, /scripts\//);
});

test('broadcast welcome finds - HANDOFF lines', () => {
  const { T, coord, rmt, lastId } = setup();
  fs.writeFileSync(path.join(coord, 'sessions', 'tester'), 'tester | t\n');
  rmt(['byebye', '1']);
  rmt(['ack', lastId(), 'handoff written'], { COORD_WHO: 'tester' });
  fs.writeFileSync(path.join(T, 'STATUS.md'), 'IN_PROGRESS\n- HANDOFF tester 2026-11-24: parked at step 4\n');
  const out = rmt(['welcome']).stdout;
  assert.match(out, /parked at step 4/);
});

test('say without text fails; unknown command prints usage', () => {
  const { rmt } = setup();
  assert.strictEqual(rmt(['say']).code, 1);
  const r = rmt(['bogus']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /usage: rmt broadcast/);
});

test('sendTo writes a targeted broadcast', () => {
  const { env } = setup();
  const prev = process.env.BROADCAST_DIR;
  process.env.BROADCAST_DIR = env.BROADCAST_DIR;
  try {
    const bc = require('../lib/broadcast');
    const id = bc.sendTo(process.cwd(), { to: 'a', cmd: 'ask', text: 'x', hours: 24 });
    const b = JSON.parse(fs.readFileSync(path.join(env.BROADCAST_DIR, id + '.json'), 'utf8'));
    assert.strictEqual(b.to, 'a');
    assert.strictEqual(b.cmd, 'ask');
    assert.strictEqual(b.id, id);
    assert.strictEqual(b.expires - b.id, 24 * 3600000);
  } finally {
    if (prev === undefined) delete process.env.BROADCAST_DIR;
    else process.env.BROADCAST_DIR = prev;
  }
});

test('message for ask names the handoff and both answers', () => {
  const { T } = setup();
  const { message } = require('../lib/broadcast');
  const m = message({ id: 7, cmd: 'ask', text: 'HANDOFF a 2026-12-01: parked', to: 'a' }, false, T);
  assert.match(m, /^\[broadcast ask 7\] /);
  assert.match(m, /HANDOFF a 2026-12-01: parked/);
  assert.match(m, /rmt handoff --done/);
  assert.match(m, /rmt broadcast ack 7 keep/);
  assert.strictEqual(message({ id: 7, cmd: 'ask', text: 'x', to: 'a' }, true, T), null);
});

test('ackNote reads the ack note or null', () => {
  const { env, coord } = setup();
  const prev = process.env.BROADCAST_DIR;
  process.env.BROADCAST_DIR = env.BROADCAST_DIR;
  try {
    const bc = require('../lib/broadcast');
    assert.strictEqual(bc.ackNote(process.cwd(), 5, 'a'), null);
    fs.mkdirSync(path.join(env.BROADCAST_DIR, '5.acks'), { recursive: true });
    fs.writeFileSync(path.join(env.BROADCAST_DIR, '5.acks', 'a.txt'), 'keep\n');
    assert.strictEqual(bc.ackNote(process.cwd(), 5, 'a'), 'keep');
    assert.ok(coord);
  } finally {
    if (prev === undefined) delete process.env.BROADCAST_DIR;
    else process.env.BROADCAST_DIR = prev;
  }
});
