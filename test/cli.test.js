const test = require('node:test');
const assert = require('node:assert');
const { runRmt } = require('./helpers');

test('rmt help exits 0 and lists usage coord autopilot broadcast land init doctor', () => {
  const r = runRmt(['help']);
  assert.strictEqual(r.code, 0);
  for (const n of ['usage', 'coord', 'autopilot', 'broadcast', 'land', 'init', 'doctor']) assert.ok(r.stdout.includes(n), n);
});

test('rmt bogus exits 3', () => {
  assert.strictEqual(runRmt(['bogus']).code, 3);
});
