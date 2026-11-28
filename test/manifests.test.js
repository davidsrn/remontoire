const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), 'utf8'));
const pkg = read('package.json');
const claude = read('.claude-plugin', 'plugin.json');
const codex = read('.codex-plugin', 'plugin.json');
const cursor = read('.cursor-plugin', 'plugin.json');
const copilot = read('.plugin', 'plugin.json');
const codexHooks = read('hooks', 'hooks-codex.json');
const cursorHooks = read('hooks', 'hooks-cursor.json');

function commands(config) {
  const out = [];
  for (const ev of Object.keys(config.hooks)) {
    for (const entry of config.hooks[ev]) {
      if (Array.isArray(entry.hooks)) for (const h of entry.hooks) out.push({ ev, command: h.command });
      else out.push({ ev, command: entry.command });
    }
  }
  return out;
}

for (const [label, manifest] of [['codex', codex], ['cursor', cursor], ['copilot', copilot]]) {
  test(`${label} manifest mirrors the shared metadata`, () => {
    assert.strictEqual(manifest.name, 'rmt');
    assert.strictEqual(manifest.version, pkg.version);
    assert.strictEqual(manifest.description, claude.description);
    assert.deepStrictEqual(manifest.author, claude.author);
    assert.strictEqual(manifest.repository, claude.repository);
    assert.strictEqual(manifest.license, claude.license);
    assert.strictEqual(manifest.skills, './skills/');
  });
}

test('codex manifest points hooks at hooks-codex.json, not hooks.json', () => {
  assert.strictEqual(codex.hooks, './hooks/hooks-codex.json');
  assert.ok(fs.existsSync(path.join(ROOT, codex.hooks)));
  assert.strictEqual(codex.interface.displayName, 'Remontoire');
  assert.strictEqual(codex.interface.shortDescription, claude.description);
  assert.strictEqual(codex.interface.logo, './assets/logo.svg');
  assert.ok(fs.existsSync(path.join(ROOT, codex.interface.logo)));
});

test('copilot manifest pins the claude hook file', () => {
  assert.strictEqual(copilot.hooks, './hooks/hooks.json');
  assert.ok(fs.existsSync(path.join(ROOT, copilot.hooks)));
});

test('cursor manifest points hooks at hooks-cursor.json', () => {
  assert.strictEqual(cursor.hooks, './hooks/hooks-cursor.json');
  assert.ok(fs.existsSync(path.join(ROOT, cursor.hooks)));
});

test('no codex or cursor manifest references hooks/hooks.json', () => {
  for (const f of [codex, cursor]) assert.doesNotMatch(JSON.stringify(f), /hooks\/hooks\.json/);
});

test('cursor hook config uses the version 1 flat shape', () => {
  assert.strictEqual(cursorHooks.version, 1);
  assert.deepStrictEqual(Object.keys(cursorHooks.hooks), ['sessionStart']);
  for (const e of cursorHooks.hooks.sessionStart) {
    assert.strictEqual(typeof e.command, 'string');
    assert.strictEqual(e.hooks, undefined);
  }
});

for (const [label, config, host] of [['codex', codexHooks, 'codex'], ['cursor', cursorHooks, 'cursor']]) {
  test(`${label} hook config wires only session-brief and session-goal`, () => {
    const cmds = commands(config);
    const names = cmds.map((c) => /hooks\/([\w-]+)\.js/.exec(c.command)[1]).sort();
    assert.deepStrictEqual(names, ['session-brief', 'session-goal']);
    for (const c of cmds) {
      const name = /hooks\/([\w-]+)\.js/.exec(c.command)[1];
      assert.ok(fs.existsSync(path.join(ROOT, 'hooks', `${name}.js`)), name);
      assert.ok(c.command.endsWith(` --host=${host}`), c.command);
      assert.doesNotMatch(c.command, /CLAUDE_PLUGIN_ROOT|asyncRewake/);
    }
    assert.doesNotMatch(JSON.stringify(config), /asyncRewake/);
  });
}

test('codex hook config is SessionStart only', () => {
  assert.deepStrictEqual(Object.keys(codexHooks.hooks), ['SessionStart']);
});

test('gemini files are absent', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'gemini-extension.json')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'GEMINI.md')));
});
