const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { tmpRoot } = require('./helpers');

const DATA = { five_hour: { utilization: 42, resets_at: null }, seven_day: { utilization: 7, resets_at: null } };

function server(status) {
  return new Promise((resolve) => {
    let hits = 0;
    const s = http.createServer((req, res) => {
      hits++;
      res.writeHead(status());
      res.end(JSON.stringify(DATA));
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
    fs.writeFileSync(cache, JSON.stringify({ ...c, at: Date.now() - 20 * 60000 }));
    assert.strictEqual(await u.readUsage(), null);
    fs.writeFileSync(cache, JSON.stringify({ ...c, at: Date.now() }));
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    assert.strictEqual(await u.readUsage(), null);
  } finally {
    srv.s.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
