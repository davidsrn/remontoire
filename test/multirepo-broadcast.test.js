const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt, runHook } = require('./helpers');
const shared = require('../lib/shared');

function setup() {
  const T = tmpRoot();
  const sharedDir = path.join(T, 'shared');
  const state = path.join(T, 'bcs');
  const mk = (name, on) => {
    const repo = tmpRepo({ name });
    fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(on ? { coord: { multiRepo: true } } : {}) + '\n');
    return repo;
  };
  const A = mk('repoa', true);
  const B = mk('repob', true);
  const C = mk('repoc', false);
  const env = { RMT_SHARED_DIR: sharedDir, BROADCAST_STATE: state, BROADCAST_POLL_SECONDS: '1', COORD_POLL: '1', RMT_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: '' };
  const rmt = (cwd, args, extra = {}) => runRmt(['broadcast', ...args], { cwd, env: { ...env, ...extra } });
  const inbox = (cwd, ev, sid) => runHook('broadcast-inbox', { hook_event_name: ev, session_id: sid, cwd }, env).stdout;
  const register = (cwd, who) => {
    const prev = process.env.RMT_SHARED_DIR;
    process.env.RMT_SHARED_DIR = sharedDir;
    try {
      shared.register(cwd, who, 'work');
    } finally {
      if (prev === undefined) delete process.env.RMT_SHARED_DIR;
      else process.env.RMT_SHARED_DIR = prev;
    }
  };
  const lastGlobalId = () =>
    fs
      .readdirSync(path.join(sharedDir, 'broadcast'))
      .filter((f) => /^\d+\.json$/.test(f))
      .map((f) => f.replace('.json', ''))
      .pop();
  return { T, sharedDir, A, B, C, env, rmt, inbox, register, lastGlobalId };
}

test('local broadcast is not delivered to another repo, --all is, and not to an opted-out repo', () => {
  const { A, B, C, rmt, inbox } = setup();
  inbox(B, 'SessionStart', 'sb');
  inbox(C, 'SessionStart', 'sc');
  rmt(A, ['report']);
  assert.strictEqual(inbox(B, 'PostToolUse', 'sb'), '');
  const r = rmt(A, ['report', '--all']);
  assert.strictEqual(r.code, 0);
  assert.match(inbox(B, 'PostToolUse', 'sb'), /Status request/);
  assert.strictEqual(inbox(C, 'PostToolUse', 'sc'), '');
});

test('--all is refused when multi-repo mode is off', () => {
  const { C, sharedDir, rmt } = setup();
  const r = rmt(C, ['report', '--all']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /multi-repo mode is off in this repo \(rmt coord multirepo on\)/);
  assert.ok(!fs.existsSync(sharedDir));
});

test('global acks, pending from the registry, status --wait', () => {
  const { A, B, rmt, register, lastGlobalId } = setup();
  register(A, 'a1');
  register(B, 'b1');
  rmt(A, ['report', '--all']);
  const id = lastGlobalId();
  rmt(B, ['ack', id, 'on it'], { COORD_WHO: 'b1' });
  const s1 = rmt(A, ['status']).stdout;
  assert.match(s1, /acked {3}repob\/b1: on it/);
  assert.match(s1, /pending repoa\/a1/);
  assert.doesNotMatch(s1, /pending repob\/b1/);
  assert.strictEqual(rmt(A, ['status', '--wait', '2']).code, 2);
  rmt(A, ['ack', id, 'me too'], { COORD_WHO: 'a1' });
  const r = rmt(A, ['status', '--wait', '3']);
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /acked {3}repoa\/a1/);
});

test('global byebye then welcome names the acking repo path', () => {
  const { A, B, rmt, lastGlobalId } = setup();
  rmt(A, ['byebye', '1', '--all']);
  rmt(B, ['ack', lastGlobalId(), 'handoff written'], { COORD_WHO: 'b1' });
  const out = rmt(A, ['welcome']).stdout;
  assert.match(out, /resuming session b1/);
  assert.ok(out.includes(shared.mainRoot(B)));
});

test('halted follows global pause and resume', () => {
  const { A, B, rmt } = setup();
  rmt(A, ['pause', '--all']);
  assert.strictEqual(rmt(B, ['halted']).code, 0);
  rmt(A, ['resume', '--all']);
  assert.strictEqual(rmt(B, ['halted']).code, 1);
});

test('a session running before the mode was switched on is not handed old global broadcasts', async () => {
  const { A, B, inbox, rmt } = setup();
  const cfg = path.join(B, '.remontoire.json');
  fs.writeFileSync(cfg, '{}\n');
  inbox(B, 'SessionStart', 's1');
  rmt(A, ['report', '--all']);
  fs.writeFileSync(cfg, JSON.stringify({ coord: { multiRepo: true } }) + '\n');
  assert.strictEqual(inbox(B, 'PostToolUse', 's1'), '');
  await new Promise((r) => setTimeout(r, 20));
  rmt(A, ['say', 'hi', '--all']);
  assert.match(inbox(B, 'PostToolUse', 's1'), /Message from the user: hi/);
});

test('mode off: local broadcast and inbox create nothing under the shared dir', () => {
  const { C, sharedDir, rmt, inbox } = setup();
  inbox(C, 'SessionStart', 'sc');
  rmt(C, ['report']);
  assert.match(inbox(C, 'PostToolUse', 'sc'), /Status request/);
  rmt(C, ['status']);
  rmt(C, ['halted']);
  assert.ok(!fs.existsSync(sharedDir));
});
