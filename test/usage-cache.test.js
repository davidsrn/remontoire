const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { tmpRoot } = require('./helpers');

const DATA = { five_hour: { utilization: 42, resets_at: null }, seven_day: { utilization: 7, resets_at: null } };

function server(status, headers = () => ({}), delayMs = 0) {
  return new Promise((resolve) => {
    let hits = 0;
    const s = http.createServer((req, res) => {
      hits++;
      setTimeout(() => {
        res.writeHead(status(), headers());
        res.end(JSON.stringify(DATA));
      }, delayMs);
    });
    s.listen(0, '127.0.0.1', () => resolve({ s, url: 'http://127.0.0.1:' + s.address().port + '/', hits: () => hits }));
  });
}

function setEnv(home, url, cache) {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, RMT_USAGE_URL: url, RMT_USAGE_CACHE: cache, RMT_NO_KEYCHAIN: '1',
    RMT_USAGE_JSON: '', AUTOPILOT_USAGE_JSON: '', ANTHROPIC_API_KEY: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_FOUNDRY: '',
  });
}

function fresh() {
  delete require.cache[require.resolve('../lib/usage')];
  return require('../lib/usage');
}

test('usage cache: fresh reading skips the endpoint, errors fall back to a recent one', async () => {
  const saved = { ...process.env };
  let code = 200;
  const srv = await server(() => code);
  try {
    const root = tmpRoot();
    const cache = path.join(root, 'cache.json');
    setEnv(root, srv.url, cache);
    const u = fresh();
    assert.strictEqual((await u.readUsage()).five_hour.utilization, 42);
    assert.strictEqual((await u.readUsage()).five_hour.utilization, 42);
    assert.strictEqual(srv.hits(), 1);
    code = 429;
    const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    fs.writeFileSync(cache, JSON.stringify({ ...c, at: Date.now() - 5 * 60000 }));
    assert.strictEqual((await u.readUsage()).five_hour.utilization, 42);
    assert.strictEqual(srv.hits(), 2);
    const blocked = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.ok(blocked.blockedUntil > Date.now() + 290000);
    assert.strictEqual((await u.readUsage()).five_hour.utilization, 42);
    assert.strictEqual(srv.hits(), 2);
    fs.writeFileSync(cache, JSON.stringify({ ...blocked, at: Date.now() - 20 * 60000 }));
    assert.strictEqual(await u.readUsage(), null);
    assert.strictEqual(srv.hits(), 2);
    fs.writeFileSync(cache, JSON.stringify({ ...c, at: Date.now() }));
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    assert.strictEqual(await u.readUsage(), null);
  } finally {
    srv.s.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

async function withServer(status, fn, headers, delayMs) {
  const saved = { ...process.env };
  const srv = await server(status, headers, delayMs);
  try {
    const root = tmpRoot();
    const cache = path.join(root, 'cache.json');
    setEnv(root, srv.url, cache);
    const read = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
    const write = (c) => fs.writeFileSync(cache, JSON.stringify(c));
    await fn({ u: fresh(), srv, cache, root, read, write });
  } finally {
    srv.s.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

const MIN = 60000;

test('usage cache: a reading is reused for 3 min', async () => {
  await withServer(() => 200, async ({ u, srv, read, write }) => {
    await u.readUsage();
    write({ ...read(), at: Date.now() - 2 * MIN });
    await u.readUsage();
    assert.strictEqual(srv.hits(), 1);
    write({ ...read(), at: Date.now() - 4 * MIN });
    await u.readUsage();
    assert.strictEqual(srv.hits(), 2);
  });
});

test('usage cache: 429 Retry-After blocks requests, 200 clears the state and appends history', async () => {
  let code = 200;
  await withServer(() => code, async ({ u, srv, root, read, write }) => {
    await u.readUsage();
    code = 429;
    write({ ...read(), at: Date.now() - 5 * MIN });
    const s = await u.usageState();
    assert.strictEqual(s.kind, 'stale');
    assert.strictEqual(s.data.five_hour.utilization, 42);
    assert.strictEqual(s.error, 'HTTP 429');
    const c = read();
    assert.ok(Math.abs(c.blockedUntil - (Date.now() + 120000)) < 5000);
    assert.ok(c.failingSince <= Date.now());
    assert.strictEqual((await u.usageState()).kind, 'stale');
    assert.strictEqual(srv.hits(), 2);
    const since = c.failingSince;
    write({ ...c, blockedUntil: Date.now() - 1 });
    await u.usageState();
    assert.strictEqual(srv.hits(), 3);
    assert.strictEqual(read().failingSince, since);
    code = 200;
    write({ ...read(), blockedUntil: Date.now() - 1 });
    const ok = await u.usageState();
    assert.strictEqual(ok.kind, 'ok');
    const after = read();
    assert.strictEqual(after.blockedUntil, undefined);
    assert.strictEqual(after.failingSince, undefined);
    const hist = fs.readFileSync(path.join(root, 'rmt-usage-history.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.strictEqual(hist.length, 2);
    assert.strictEqual(hist[1].five_hour.utilization, 42);
    assert.ok(!isNaN(Date.parse(hist[1].at)));
  }, () => (code === 429 ? { 'Retry-After': '120' } : {}));
});

test('usage cache: missing or unparsable Retry-After gives 300 s, 5xx gives 60 s', async () => {
  for (const [code, headers, ms] of [[429, {}, 300000], [429, { 'Retry-After': 'soon' }, 300000], [503, {}, 60000]]) {
    await withServer(() => code, async ({ u, read }) => {
      const s = await u.usageState();
      assert.strictEqual(s.kind, 'limited');
      assert.strictEqual(s.data, null);
      assert.ok(Math.abs(read().blockedUntil - (Date.now() + ms)) < 5000, code + ' ' + JSON.stringify(headers));
      assert.strictEqual(await u.readUsage(), null);
    }, () => headers);
  }
});

test('usage cache: 401 is permanent and never blocks', async () => {
  await withServer(() => 401, async ({ u, srv, cache }) => {
    const s = await u.usageState();
    assert.strictEqual(s.kind, 'unavailable');
    assert.strictEqual(s.error, 'HTTP 401');
    assert.ok(!fs.existsSync(cache) || JSON.parse(fs.readFileSync(cache, 'utf8')).blockedUntil === undefined);
    await u.usageState();
    assert.strictEqual(srv.hits(), 2);
  });
});

test('usage cache: API billing is unavailable without a request or cache access', async () => {
  await withServer(() => 200, async ({ u, srv, cache }) => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const s = await u.usageState();
    assert.strictEqual(s.kind, 'unavailable');
    assert.match(s.error, /^API billing/);
    assert.strictEqual(srv.hits(), 0);
    assert.ok(!fs.existsSync(cache));
  });
});

test('usage cache: concurrent readers make one request', async () => {
  await withServer(() => 200, async ({ u, srv, cache }) => {
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => u.readUsage()));
    assert.ok(all.every((d) => d && d.five_hour.utilization === 42));
    assert.strictEqual(srv.hits(), 1);
    assert.ok(!fs.existsSync(cache + '.lock'));
  }, undefined, 300);
});

test('usage cache: a lock older than 15 s is taken over', async () => {
  await withServer(() => 200, async ({ u, srv, cache }) => {
    fs.writeFileSync(cache + '.lock', '');
    const old = (Date.now() - 20000) / 1000;
    fs.utimesSync(cache + '.lock', old, old);
    assert.strictEqual((await u.readUsage()).five_hour.utilization, 42);
    assert.strictEqual(srv.hits(), 1);
    assert.ok(!fs.existsSync(cache + '.lock'));
  });
});

test('usage cache: a held lock with no cache change waits 2 s and is limited, not unavailable', async () => {
  await withServer(() => 200, async ({ u, srv, cache }) => {
    fs.writeFileSync(cache + '.lock', '');
    const t0 = Date.now();
    const s = await u.usageState();
    const took = Date.now() - t0;
    assert.ok(took >= 1800 && took < 4000, String(took));
    assert.strictEqual(s.kind, 'limited');
    assert.strictEqual(srv.hits(), 0);
  });
});

test('usage cache: history past 1 MB keeps the newer half', async () => {
  await withServer(() => 200, async ({ u, root }) => {
    const h = path.join(root, 'rmt-usage-history.jsonl');
    const line = (i) => JSON.stringify({ at: new Date(i).toISOString(), n: i, pad: 'x'.repeat(100) });
    const lines = [];
    for (let i = 0; i < 9000; i++) lines.push(line(i));
    fs.writeFileSync(h, lines.join('\n') + '\n');
    assert.ok(fs.statSync(h).size > 1024 * 1024);
    await u.readUsage();
    const kept = fs.readFileSync(h, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(fs.statSync(h).size < 1024 * 1024);
    assert.ok(kept[0].n >= 4000);
    assert.strictEqual(kept[kept.length - 1].five_hour.utilization, 42);
  });
});

const RL = { five_hour: { used_percentage: 23.5, resets_at: 1738425600 }, seven_day: { used_percentage: 41.2, resets_at: 1738857600 } };

function setup() {
  const root = tmpRoot();
  const cache = path.join(root, 'cache.json');
  return { root, cache, hist: path.join(root, 'rmt-usage-history.jsonl') };
}

test('recordReading: fills the cache so usageState is ok without a request', async () => {
  const saved = { ...process.env };
  const srv = await server(() => 200);
  try {
    const { root, cache } = setup();
    setEnv(root, srv.url, cache);
    const u = fresh();
    u.recordReading(RL);
    const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.strictEqual(c.data.five_hour.utilization, 23.5);
    assert.strictEqual(c.data.five_hour.resets_at, new Date(1738425600 * 1000).toISOString());
    assert.strictEqual(c.data.seven_day.utilization, 41.2);
    const s = await u.usageState();
    assert.strictEqual(s.kind, 'ok');
    assert.strictEqual(s.data.five_hour.utilization, 23.5);
    assert.strictEqual(srv.hits(), 0);
  } finally {
    srv.s.close();
    process.env = saved;
  }
});

test('recordReading: keeps a cached window the payload lacks only while its reset is in the future', () => {
  const saved = { ...process.env };
  try {
    const { root, cache } = setup();
    setEnv(root, 'http://127.0.0.1:1/', cache);
    const u = fresh();
    const future = new Date(Date.now() + 3600000).toISOString();
    const past = new Date(Date.now() - 3600000).toISOString();
    fs.writeFileSync(cache, JSON.stringify({ at: Date.now(), data: { five_hour: { utilization: 1, resets_at: future }, seven_day: { utilization: 9, resets_at: future } } }));
    u.recordReading({ five_hour: RL.five_hour });
    let c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.strictEqual(c.data.five_hour.utilization, 23.5);
    assert.deepStrictEqual(c.data.seven_day, { utilization: 9, resets_at: future });
    fs.writeFileSync(cache, JSON.stringify({ at: Date.now(), data: { seven_day: { utilization: 9, resets_at: past } } }));
    u.recordReading({ five_hour: RL.five_hour });
    c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.strictEqual(c.data.seven_day, undefined);
  } finally {
    process.env = saved;
  }
});

test('recordReading: clears failingSince and error, keeps blockedUntil', async () => {
  const saved = { ...process.env };
  const srv = await server(() => 200);
  try {
    const { root, cache } = setup();
    setEnv(root, srv.url, cache);
    const u = fresh();
    const blockedUntil = Date.now() + 200000;
    fs.writeFileSync(cache, JSON.stringify({ at: Date.now() - 600000, data: DATA, failingSince: Date.now() - 300000, blockedUntil, error: 'HTTP 429' }));
    u.recordReading(RL);
    const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.strictEqual(c.failingSince, undefined);
    assert.strictEqual(c.error, undefined);
    assert.strictEqual(c.blockedUntil, blockedUntil);
    const s = await u.usageState();
    assert.strictEqual(s.kind, 'ok');
    assert.strictEqual(srv.hits(), 0);
  } finally {
    srv.s.close();
    process.env = saved;
  }
});

test('recordReading: appends history at most once per 3 min', () => {
  const saved = { ...process.env };
  try {
    const { root, cache, hist } = setup();
    setEnv(root, 'http://127.0.0.1:1/', cache);
    const u = fresh();
    const lines = () => fs.readFileSync(hist, 'utf8').split('\n').filter(Boolean).length;
    u.recordReading(RL);
    u.recordReading(RL);
    assert.strictEqual(lines(), 1);
    const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    assert.ok(c.historyAt);
    fs.writeFileSync(cache, JSON.stringify({ ...c, historyAt: Date.now() - 4 * 60000 }));
    u.recordReading(RL);
    assert.strictEqual(lines(), 2);
  } finally {
    process.env = saved;
  }
});

test('recordReading: empty or malformed input leaves the cache untouched', () => {
  const saved = { ...process.env };
  try {
    const { root, cache } = setup();
    setEnv(root, 'http://127.0.0.1:1/', cache);
    const u = fresh();
    const before = JSON.stringify({ at: 5, data: DATA });
    fs.writeFileSync(cache, before);
    for (const bad of [undefined, null, 'x', {}, { five_hour: {} }, { five_hour: { used_percentage: 'a' } }, { five_hour: null, seven_day: 3 }]) {
      assert.doesNotThrow(() => u.recordReading(bad));
    }
    assert.strictEqual(fs.readFileSync(cache, 'utf8'), before);
  } finally {
    process.env = saved;
  }
});

test('forecast: when the 5h window fills at the recent pace', () => {
  const saved = { ...process.env };
  try {
    const { root, cache, hist } = setup();
    setEnv(root, 'http://127.0.0.1:1/', cache);
    const u = fresh();
    const now = Date.now();
    const reset = new Date(now + 3 * 3600000).toISOString();
    const row = (min, pct, r = reset) => JSON.stringify({ at: new Date(now - min * 60000).toISOString(), five_hour: { utilization: pct, resets_at: r } });
    const w = (pct) => ({ utilization: pct, resets_at: reset });
    const write = (...rows) => fs.writeFileSync(hist, rows.join('\n') + '\n');
    assert.strictEqual(u.forecast(w(50), now), null);
    write(row(120, 0), row(20, 40), 'not json', row(5, 45));
    assert.strictEqual(u.forecast(w(50), now), now + 100 * 60000);
    assert.match(u.fiveHourLine({ five_hour: w(50) }), /^5h: 50% \(resets .*\), full about \d\d:\d\d at this pace$/);
    assert.strictEqual(u.forecast(w(41), now), null, 'resets first');
    assert.strictEqual(u.forecast(w(40), now), null, 'not moving');
    write(row(5, 10));
    assert.strictEqual(u.forecast(w(50), now), null, 'too short');
    write(row(20, 10, new Date(now - 60000).toISOString()));
    assert.strictEqual(u.forecast(w(50), now), null, 'another window');
    write(row(20, 40, new Date(Date.parse(reset) + 900).toISOString()));
    assert.ok(u.forecast(w(50), now), 'reset time may differ by less than a minute');
    assert.strictEqual(u.forecast(undefined, now), null);
  } finally {
    process.env = saved;
  }
});
