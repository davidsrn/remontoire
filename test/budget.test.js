const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tmpRoot, tmpRepo } = require('./helpers');

const AP = tmpRoot();
process.env.AUTOPILOT_DIR = AP;
const budget = require('../lib/budget');
const { loadConfig } = require('../lib/config');
const { sessionId } = require('../lib/autopilot');

const BLANK = {
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
  CLAUDE_CONFIG_DIR: '',
};

async function withEnv(extra, fn) {
  const home = tmpRoot();
  const env = { ...BLANK, HOME: home, USERPROFILE: home, ...extra };
  const saved = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    process.env[k] = env[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function repoWith(usage) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, usage }));
  return repo;
}

const win = (u, r = '2030-01-01T00:00:00Z') => ({ utilization: u, resets_at: r });

test('config defaults for budget keys', () => {
  const repo = repoWith({ sessionPct: null });
  const { config } = loadConfig(repo);
  assert.strictEqual(config.usage.sessionPct, 0);
  assert.strictEqual(config.usage.sessionUsd, 5);
  assert.strictEqual(config.usage.budgetWarnAt, 0.8);
});

test('observe tracks baseline, carry across windows, never negative', () => {
  const sid = 'obs1';
  let b = budget.observe(sid, win(10));
  assert.strictEqual(b.start, 10);
  b = budget.observe(sid, win(25));
  assert.strictEqual(b.last - b.start + b.carried, 15);
  b = budget.observe(sid, win(4, '2030-01-01T05:00:00Z'));
  assert.strictEqual(b.carried, 15);
  assert.strictEqual(b.start, 4);
  b = budget.observe(sid, win(9, '2030-01-01T05:00:00Z'));
  assert.strictEqual(b.carried + Math.max(0, b.last - b.start), 20);
  b = budget.observe(sid, win(2, '2030-01-01T05:00:00Z'));
  assert.ok(b.carried + Math.max(0, b.last - b.start) >= 0);
});

test('state pct levels', async () => {
  await withEnv({}, async () => {
    const repo = repoWith({ sessionPct: 20 });
    await budget.state(repo, 'p1', { five_hour: win(10) });
    let s = await budget.state(repo, 'p1', { five_hour: win(25) });
    assert.strictEqual(s.mode, 'pct');
    assert.strictEqual(s.spend, 15);
    assert.strictEqual(s.level, 'ok');
    s = await budget.state(repo, 'p1', { five_hour: win(26) });
    assert.strictEqual(s.level, 'warn');
    s = await budget.state(repo, 'p1', { five_hour: win(30) });
    assert.strictEqual(s.level, 'spent');
    s = await budget.state(repo, 'p1', null);
    assert.strictEqual(s.level, 'unmeasured');
    const off = await budget.state(repoWith({ sessionPct: 0 }), 'p1', null);
    assert.strictEqual(off.level, 'off');
  });
});

test('state pct with undefined usage reads RMT_USAGE_JSON', async () => {
  const fake = JSON.stringify({ five_hour: win(10), seven_day: win(1) });
  await withEnv({ RMT_USAGE_JSON: fake }, async () => {
    const s = await budget.state(repoWith({ sessionPct: 20 }), 'p2', undefined);
    assert.strictEqual(s.level, 'ok');
    assert.strictEqual(s.spend, 0);
  });
});

test('state usd levels', async () => {
  await withEnv({ ANTHROPIC_API_KEY: 'x' }, async () => {
    const repo = repoWith({});
    assert.strictEqual(budget.mode(repo), 'usd');
    let s = await budget.state(repo, 'u1');
    assert.strictEqual(s.level, 'unmeasured');
    assert.strictEqual(s.spend, null);
    budget.writeCost('u1', 3.9);
    assert.strictEqual(budget.readCost('u1'), 3.9);
    s = await budget.state(repo, 'u1');
    assert.strictEqual(s.level, 'ok');
    budget.writeCost('u1', 4.1);
    assert.strictEqual((await budget.state(repo, 'u1')).level, 'warn');
    budget.writeCost('u1', 5);
    assert.strictEqual((await budget.state(repo, 'u1')).level, 'spent');
    const off = await budget.state(repoWith({ sessionUsd: 0 }), 'u1');
    assert.strictEqual(off.level, 'off');
  });
});

test('sessionId precedence', () => {
  assert.strictEqual(sessionId({ CLAUDE_CODE_SESSION_ID: 'a' }), 'a');
  assert.strictEqual(sessionId({ RMT_SESSION_ID: 'r', CLAUDE_CODE_SESSION_ID: 'a' }), 'r');
  assert.strictEqual(sessionId({}), null);
});
