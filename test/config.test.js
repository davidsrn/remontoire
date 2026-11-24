const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo } = require('./helpers');
const { loadConfig, CONFIG_VERSION, EFFORT_TIERS, forcedEffort, resolveEffort, resolveModel } = require('../lib/config');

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
