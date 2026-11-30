const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');

function setup() {
  const T = tmpRoot();
  const D = path.join(T, 'coord');
  fs.mkdirSync(D);
  const BC = path.join(T, 'bc');
  const base = { COORD_DIR: D, BROADCAST_DIR: BC, BROADCAST_POLL_SECONDS: '1', COORD_WHO: undefined, RMT_SESSION_ID: undefined, CLAUDE_CODE_SESSION_ID: undefined };
  const coord = (cwd, sid, args) => runRmt(['coord', ...args], { cwd, env: { ...base, RMT_SESSION_ID: sid } });
  const bcast = (cwd, sid, args) => runRmt(['broadcast', ...args], { cwd, env: { ...base, RMT_SESSION_ID: sid } });
  return { T, D, BC, coord, bcast };
}

test('hello pins the name so beat works from another branch', () => {
  const { D, coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const b = tmpRepo({ branch: 'feature/b' });
  assert.strictEqual(coord(a, 's1', ['hello', 'x']).code, 0);
  assert.strictEqual(coord(a, 's1', ['claim', 'emu-5560', 'y']).code, 0);
  assert.strictEqual(fs.readFileSync(path.join(D, 'sids', 's1'), 'utf8').trim(), 'feature-a');
  assert.strictEqual(coord(b, 's1', ['beat', 'emu-5560']).code, 0);
});

test('beat from a different session exits 1 and names the owner', () => {
  const { coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const b = tmpRepo({ branch: 'feature/b' });
  coord(a, 's1', ['hello', 'x']);
  coord(a, 's1', ['claim', 'emu-5560', 'y']);
  const r = coord(b, 's2', ['beat', 'emu-5560']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /^emu-5560 held by feature-a, not feature-b /);
});

test('beat on an absent lock says not held', () => {
  const { coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const r = coord(a, 's1', ['beat', 'emu-5560']);
  assert.strictEqual(r.code, 1);
  assert.match(r.stderr, /emu-5560 not held/);
});

test('broadcast ack from another checkout uses the pinned name', () => {
  const { BC, coord, bcast } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const dev = tmpRepo({ branch: 'develop' });
  coord(a, 's1', ['hello', 'x']);
  bcast(dev, 's9', ['report']);
  const id = fs.readdirSync(BC).find((f) => /^\d+\.json$/.test(f)).replace('.json', '');
  const r = bcast(dev, 's1', ['ack', id, 'ok']);
  assert.match(r.stdout, /^acked \d+ as feature-a\n$/);
  assert.strictEqual(r.stderr, '');
  assert.ok(fs.existsSync(path.join(BC, id + '.acks', 'feature-a.txt')));
  assert.ok(!fs.existsSync(path.join(BC, id + '.acks', 'develop.txt')));
  assert.strictEqual(bcast(dev, 's9', ['status', id, '--wait', '3']).code, 0);
});

test('broadcast ack warns when the name is not on the board', () => {
  const { coord, BC, bcast } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const dev = tmpRepo({ branch: 'develop' });
  coord(a, 's1', ['hello', 'x']);
  bcast(dev, 's9', ['report']);
  const id = fs.readdirSync(BC).find((f) => /^\d+\.json$/.test(f)).replace('.json', '');
  const r = bcast(dev, 's2', ['ack', id, 'ok']);
  assert.match(r.stdout, /^acked \d+ as develop\n$/);
  assert.match(r.stderr, /^warning: develop is not on the coord board; /);
});

test('bye removes the pin', () => {
  const { D, coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  coord(a, 's1', ['hello', 'x']);
  assert.ok(fs.existsSync(path.join(D, 'sids', 's1')));
  coord(a, 's1', ['bye']);
  assert.ok(!fs.existsSync(path.join(D, 'sids', 's1')));
});

test('prune removes orphan pins only', () => {
  const { D, coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  coord(a, 's1', ['hello', 'x']);
  fs.writeFileSync(path.join(D, 'sids', 'dead'), 'gone\n');
  coord(a, 's1', ['prune']);
  assert.ok(fs.existsSync(path.join(D, 'sids', 's1')));
  assert.ok(!fs.existsSync(path.join(D, 'sids', 'dead')));
});

test('on main a pin satisfies the name check, no pin still refuses', () => {
  const { D, coord } = setup();
  const m = tmpRepo({ branch: 'main' });
  const a = tmpRepo({ branch: 'feature/a' });
  assert.strictEqual(coord(m, 's1', ['claim', 'phone', 'x']).code, 3);
  coord(a, 's1', ['hello', 'x']);
  const r = coord(m, 's1', ['claim', 'phone', 'x']);
  assert.strictEqual(r.code, 0);
  assert.match(fs.readFileSync(path.join(D, 'locks', 'phone', 'owner'), 'utf8'), /^feature-a\r?\n/);
  assert.strictEqual(coord(m, 's2', ['claim', 'watch', 'x']).code, 3);
});

test('hello under another COORD_WHO does not overwrite a live pin', () => {
  const { D, coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const b = tmpRepo({ branch: 'feature/b' });
  const pin = path.join(D, 'sids', 's1');
  coord(a, 's1', ['hello', 'x']);
  const r = runRmt(['coord', 'hello', 'y'], { cwd: b, env: { COORD_DIR: D, COORD_WHO: 'B', RMT_SESSION_ID: 's1', CLAUDE_CODE_SESSION_ID: undefined } });
  assert.match(r.stdout, /^hello B/);
  assert.strictEqual(fs.readFileSync(pin, 'utf8').trim(), 'feature-a');
  coord(a, 's1', ['claim', 'emu-5560', 'z']);
  assert.strictEqual(coord(b, 's1', ['beat', 'emu-5560']).code, 0);
});

test('bye only removes the pin when it names the same who', () => {
  const { D, coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const b = tmpRepo({ branch: 'feature/b' });
  const pin = path.join(D, 'sids', 's1');
  coord(a, 's1', ['hello', 'x']);
  runRmt(['coord', 'bye'], { cwd: b, env: { COORD_DIR: D, COORD_WHO: 'B', RMT_SESSION_ID: 's1', CLAUDE_CODE_SESSION_ID: undefined } });
  assert.ok(fs.existsSync(pin));
  coord(b, 's1', ['bye']);
  assert.ok(!fs.existsSync(pin));
});

test('hello re-pins once the pinned session is gone', () => {
  const { D, coord } = setup();
  const a = tmpRepo({ branch: 'feature/a' });
  const b = tmpRepo({ branch: 'feature/b' });
  const pin = path.join(D, 'sids', 's1');
  coord(a, 's1', ['hello', 'x']);
  fs.rmSync(path.join(D, 'sessions', 'feature-a'));
  runRmt(['coord', 'hello', 'y'], { cwd: b, env: { COORD_DIR: D, COORD_WHO: 'B', RMT_SESSION_ID: 's1', CLAUDE_CODE_SESSION_ID: undefined } });
  assert.strictEqual(fs.readFileSync(pin, 'utf8').trim(), 'B');
});
