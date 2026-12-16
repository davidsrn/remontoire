const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo } = require('./helpers');
const { loadConfig, CONFIG_VERSION, EFFORT_TIERS, AGY_SUBAGENT_MODELS, forcedEffort, resolveEffort, resolveModel, HOSTS, hostList, hasModelTable, DEFAULTS } =require('../lib/config');

function writeCfg(dir, text) {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'remontoire.json'), text);
}

test('defaults when no file', () => {
  const repo = tmpRepo();
  const { config, found } = loadConfig(repo);
  assert.strictEqual(found, false);
  assert.strictEqual(config.git.mode, 'pr');
  assert.strictEqual(config.git.base, 'main');
  assert.strictEqual(config.git.merge, 'human');
  assert.strictEqual(config.usage.denyAgentAt, 90);
  assert.strictEqual(config.keepalive.seconds, 3300);
  assert.strictEqual(config.keepalive.maxWakes, 3);
  assert.strictEqual(config.keepalive.idleWakes, 0);
});

test('file overrides merge deeply', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"git":{"mode":"local"}}');
  const { config, found } = loadConfig(repo);
  assert.strictEqual(found, true);
  assert.strictEqual(config.git.mode, 'local');
  assert.strictEqual(config.git.base, 'main');
});

test('invalid JSON falls back', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{nope');
  const { config, found } = loadConfig(repo);
  assert.strictEqual(found, false);
  assert.strictEqual(config.git.mode, 'pr');
});

test('wrong type ignored', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"git":{"protected":"main"}}');
  assert.deepStrictEqual(loadConfig(repo).config.git.protected, ['main']);
});

test('resolves from a subdirectory and from a worktree', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"git":{"mode":"local"}}');
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'cfg'], { stdio: 'ignore' });
  const sub = path.join(repo, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  assert.strictEqual(loadConfig(sub).config.git.mode, 'local');

  const wt = path.join(path.dirname(repo), 'wt');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-b', 'feat', wt], { stdio: 'ignore' });
  assert.strictEqual(loadConfig(wt).config.git.mode, 'local');
  writeCfg(wt, '{"git":{"mode":"gitflow"}}');
  assert.strictEqual(loadConfig(wt).config.git.mode, 'gitflow');
  assert.strictEqual(loadConfig(repo).config.git.mode, 'local');
});

test('missing version reads as 1, no mismatch', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"git":{"mode":"local"}}');
  const { config, versionMismatch } = loadConfig(repo);
  assert.strictEqual(CONFIG_VERSION, 1);
  assert.strictEqual(config.version, 1);
  assert.strictEqual(versionMismatch, false);
});

test('non-numeric version counts as 1, no mismatch', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"version":"2"}');
  const { config, versionMismatch } = loadConfig(repo);
  assert.strictEqual(config.version, 1);
  assert.strictEqual(versionMismatch, false);
});

test('version 2 flags versionMismatch and still loads known keys', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"version":2,"git":{"mode":"local"},"future":true}');
  const { config, versionMismatch, found } = loadConfig(repo);
  assert.strictEqual(found, true);
  assert.strictEqual(versionMismatch, true);
  assert.strictEqual(config.git.mode, 'local');
});

test('no file means no mismatch', () => {
  assert.strictEqual(loadConfig(tmpRepo()).versionMismatch, false);
});

test('.remontoire.json takes precedence over .claude/remontoire.json and sets configPath', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"git":{"mode":"local"}}');
  assert.strictEqual(loadConfig(repo).configPath, '.claude/remontoire.json');
  fs.writeFileSync(path.join(repo, '.remontoire.json'), '{"host":"antigravity","git":{"mode":"gitflow"}}');
  const loaded = loadConfig(repo);
  assert.strictEqual(loaded.found, true);
  assert.strictEqual(loaded.configPath, '.remontoire.json');
  assert.strictEqual(loaded.config.host, 'antigravity');
  assert.strictEqual(loaded.config.git.mode, 'gitflow');
});

test('invalid .remontoire.json does not fall back to .claude/remontoire.json', () => {
  const repo = tmpRepo();
  writeCfg(repo, '{"git":{"mode":"local"}}');
  fs.writeFileSync(path.join(repo, '.remontoire.json'), '{broken');
  const loaded = loadConfig(repo);
  assert.strictEqual(loaded.found, false);
  assert.strictEqual(loaded.configPath, null);
  assert.strictEqual(loaded.config.git.mode, 'pr');
});

test('invalid host normalizes to both', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), '{"host":"other"}');
  const loaded = loadConfig(repo);
  assert.strictEqual(loaded.found, true);
  assert.strictEqual(loaded.config.host, 'both');
});

test('effort routing helpers resolve tiers and forceEffort overrides', () => {
  assert.deepStrictEqual(EFFORT_TIERS, ['low', 'medium', 'high']);
  assert.deepStrictEqual(AGY_SUBAGENT_MODELS, ['inherit', 'flash_lite', 'flash', 'pro']);
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({
    models: { low: 'haiku', medium: 'sonnet', high: 'opus', antigravity: { low: 'flash_lite', medium: 'flash', high: 'pro' } },
  }));
  const { config } = loadConfig(repo);
  assert.strictEqual(forcedEffort(config), null);
  assert.strictEqual(resolveEffort(config, 'high'), 'high');
  assert.strictEqual(resolveEffort(config, 'bogus'), 'medium');
  assert.strictEqual(resolveModel(config, 'low', 'claude'), 'haiku');
  assert.strictEqual(resolveModel(config, 'high', 'antigravity'), 'pro');

  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({
    models: { antigravity: { low: 'gemini-4-hydrogen-low', medium: 'gemini-4-neon-medium', high: 'gemini-4-neon-high' } },
  }));
  const rawIdsCfg = loadConfig(repo).config;
  assert.strictEqual(resolveModel(rawIdsCfg, 'low', 'antigravity'), 'flash');
  assert.strictEqual(resolveModel(rawIdsCfg, 'medium', 'antigravity'), 'inherit');
  assert.strictEqual(resolveModel(rawIdsCfg, 'high', 'antigravity'), 'pro');

  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ models: { forceEffort: 'low' } }));
  const c2 = loadConfig(repo).config;
  assert.strictEqual(forcedEffort(c2), 'low');
  assert.strictEqual(resolveEffort(c2, 'high'), 'low');
  assert.strictEqual(resolveModel(c2, 'high', 'claude'), 'haiku');
  assert.strictEqual(resolveModel(c2, 'high', 'antigravity'), 'flash');

  const prev = process.env.RMT_FORCE_EFFORT;
  process.env.RMT_FORCE_EFFORT = 'high';
  try {
    assert.strictEqual(forcedEffort(c2), 'high');
    assert.strictEqual(resolveModel(c2, 'low', 'claude'), 'opus');
    process.env.RMT_FORCE_EFFORT = 'invalid';
    assert.strictEqual(forcedEffort(c2), 'low');
  } finally {
    if (prev === undefined) delete process.env.RMT_FORCE_EFFORT;
    else process.env.RMT_FORCE_EFFORT = prev;
  }
});

test('hostList resolves hosts and the legacy host', () => {
  assert.deepStrictEqual(hostList({ host: 'both', hosts: [] }), ['claude', 'antigravity']);
  assert.deepStrictEqual(hostList({ host: 'claude', hosts: [] }), ['claude']);
  assert.deepStrictEqual(hostList({ host: 'antigravity', hosts: [] }), ['antigravity']);
  assert.deepStrictEqual(hostList({ host: 'both', hosts: ['codex', 'claude', 'codex', 'nope'] }), ['codex', 'claude']);
  assert.deepStrictEqual(hostList({ host: 'both', hosts: ['nope'] }), ['claude', 'antigravity']);
  assert.deepStrictEqual(HOSTS, ['claude', 'antigravity', 'codex', 'cursor', 'copilot']);
  assert.strictEqual(hasModelTable('claude'), true);
  assert.strictEqual(hasModelTable('antigravity'), true);
  assert.strictEqual(hasModelTable('codex'), false);
});

test('loadConfig defaults hosts to an empty list', () => {
  const dir = tmpRepo();
  writeCfg(dir, '{"version":1,"host":"both"}');
  const { config } = loadConfig(dir);
  assert.deepStrictEqual(config.hosts, []);
  assert.deepStrictEqual(hostList(config), ['claude', 'antigravity']);
});

test('rmt config', async (t) => {
  const { runRmt } = require('./helpers');
  const rmt = (repo, ...args) => runRmt(['config', ...args], { cwd: repo });
  const rd = (repo, f = '.remontoire.json') => JSON.parse(fs.readFileSync(path.join(repo, f), 'utf8'));

  await t.test('show lists defaults, file keys and unknown keys', () => {
    const repo = tmpRepo();
    fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { mode: 'local' }, extra: 1 }));
    const r = rmt(repo);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /^git\.mode = "local"  \[file\]$/m);
    assert.match(r.stdout, /^git\.base = "main"  \[default\]$/m);
    assert.match(r.stdout, /^usage\.contextAt = \[50,80,90\]  \[default\]$/m);
    assert.match(r.stdout, /^extra = 1  \[file \(not in defaults\)\]$/m);
  });

  await t.test('get prints JSON', () => {
    const repo = tmpRepo();
    assert.strictEqual(rmt(repo, 'get', 'git.protected').stdout.trim(), '["main"]');
    assert.strictEqual(rmt(repo, 'get', 'nope').code, 2);
  });

  await t.test('set creates file, parses JSON, preserves the rest', () => {
    const repo = tmpRepo();
    assert.strictEqual(rmt(repo, 'set', 'usage.wrapUpAt', '97').code, 0);
    assert.deepStrictEqual(rd(repo), { usage: { wrapUpAt: 97 } });
    assert.strictEqual(rmt(repo, 'set', 'git.protected', '["main","dev"]').code, 0);
    assert.strictEqual(rmt(repo, 'set', 'coord.multiRepo', 'true').code, 0);
    assert.strictEqual(rmt(repo, 'set', 'git.base', 'trunk').code, 0);
    assert.deepStrictEqual(rd(repo), { usage: { wrapUpAt: 97 }, git: { protected: ['main', 'dev'], base: 'trunk' }, coord: { multiRepo: true } });
    assert.ok(fs.readFileSync(path.join(repo, '.remontoire.json'), 'utf8').startsWith('{\n  "usage": {\n    "wrapUpAt": 97'));
  });

  await t.test('set writes to .claude/remontoire.json when that is the one found', () => {
    const repo = tmpRepo();
    writeCfg(repo, '{"git":{"mode":"local"}}');
    assert.strictEqual(rmt(repo, 'set', 'git.base', 'dev').code, 0);
    assert.deepStrictEqual(rd(repo, '.claude/remontoire.json'), { git: { mode: 'local', base: 'dev' } });
    assert.ok(!fs.existsSync(path.join(repo, '.remontoire.json')));
  });

  await t.test('set rejects invalid values with exit 2 and writes nothing', () => {
    const repo = tmpRepo();
    for (const a of [['usage.wrapUpAt', 'abc'], ['coord.multiRepo', '"yes"'], ['git.protected', '"main"'], ['models.forceEffort', 'max'], ['host', 'vim'], ['bogus.key', '1'], ['git.base']]) {
      assert.strictEqual(rmt(repo, 'set', ...a).code, 2, a.join(' '));
    }
    assert.ok(!fs.existsSync(path.join(repo, '.remontoire.json')));
    assert.strictEqual(rmt(repo, 'set', 'models.forceEffort', 'high').code, 0);
    assert.strictEqual(rmt(repo, 'set', 'models.forceEffort', '').code, 0);
    const badAgy = rmt(repo, 'set', 'models.antigravity.high', 'gemini-4-neon-high');
    assert.strictEqual(badAgy.code, 2);
    assert.match(badAgy.stderr, /inherit, flash_lite, flash, pro/);
    assert.strictEqual(rmt(repo, 'set', 'models.antigravity.low', 'flash_lite').code, 0);
    assert.strictEqual(rd(repo).models.antigravity.low, 'flash_lite');
    assert.strictEqual(rmt(repo, 'set', 'host', 'claude').code, 0);
    assert.strictEqual(rmt(repo, 'set', 'git.base', '123').code, 0);
    assert.strictEqual(rd(repo).git.base, '123');
  });

  await t.test('set hosts accepts a comma list', () => {
    const repo = tmpRepo();
    assert.strictEqual(rmt(repo, 'set', 'hosts', 'claude,codex').code, 0);
    assert.deepStrictEqual(rd(repo).hosts, ['claude', 'codex']);
    const bad = rmt(repo, 'set', 'hosts', 'claude,x');
    assert.strictEqual(bad.code, 2);
    assert.match(bad.stderr, /hosts entries must be one of: claude, antigravity, codex, cursor, copilot/);
    assert.deepStrictEqual(rd(repo).hosts, ['claude', 'codex']);
  });

  await t.test('set hosts validates entries', () => {
    const repo = tmpRepo();
    assert.strictEqual(rmt(repo, 'set', 'hosts', '["claude","codex"]').code, 0);
    assert.deepStrictEqual(rd(repo).hosts, ['claude', 'codex']);
    const bad = rmt(repo, 'set', 'hosts', '["claude","x"]');
    assert.strictEqual(bad.code, 2);
    assert.match(bad.stderr, /hosts entries must be one of: claude, antigravity, codex, cursor, copilot/);
    assert.deepStrictEqual(rd(repo).hosts, ['claude', 'codex']);
    assert.strictEqual(rmt(repo, 'set', 'host', 'both').code, 0);
  });

  await t.test('unset removes only that key and prunes empty parents', () => {
    const repo = tmpRepo();
    fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ git: { base: 'dev' }, usage: { wrapUpAt: 97, denyAgentAt: 80 } }));
    assert.strictEqual(rmt(repo, 'unset', 'git.base').code, 0);
    assert.strictEqual(rmt(repo, 'unset', 'usage.wrapUpAt').code, 0);
    assert.deepStrictEqual(rd(repo), { usage: { denyAgentAt: 80 } });
    assert.strictEqual(rmt(repo, 'unset', 'usage.wrapUpAt').code, 0);
  });

  await t.test('bad usage exits 2, outside git exits 3', () => {
    const repo = tmpRepo();
    assert.strictEqual(rmt(repo, 'frob').code, 2);
    assert.strictEqual(rmt(repo, 'get').code, 2);
    assert.strictEqual(runRmt(['config', 'show'], { cwd: path.dirname(repo) }).code, 3);
  });
});

test('defaults include template state', () => {
  assert.deepStrictEqual(DEFAULTS.state.templates, {});
  assert.deepStrictEqual(DEFAULTS.state.templateHashes, {});
});
