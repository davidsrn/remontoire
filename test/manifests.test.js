const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), 'utf8'));
const pkg = read('package.json');
const rootPlugin = read('plugin.json');
const claude = read('.claude-plugin', 'plugin.json');
const marketplace = read('.claude-plugin', 'marketplace.json');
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

test('package.json, root plugin.json, and marketplace.json align for publish', () => {
  assert.strictEqual(pkg.private, undefined);
  assert.strictEqual(pkg.description, claude.description);
  assert.ok(Array.isArray(pkg.files));
  assert.strictEqual(rootPlugin.description, claude.description);
  assert.strictEqual(rootPlugin.version, pkg.version);
  assert.strictEqual(claude.version, pkg.version);
  assert.strictEqual(marketplace.plugins[0].description, claude.description);
  assert.strictEqual(pkg.scripts.prepublishOnly, 'node scripts/run-tests.js');
});

test('npm pack dry-run ships required files and excludes local/private files', () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-npm-cache-'));
  try {
    const env = { ...process.env, npm_config_cache: cacheDir };
    const r = process.platform === 'win32'
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm pack --dry-run --json'], { cwd: ROOT, encoding: 'utf8', env })
      : spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8', env });
    assert.strictEqual(r.status, 0, r.stderr);
    const files = JSON.parse(r.stdout)[0].files.map((f) => f.path);
    const packed = new Set(files);
    for (const req of [
      'bin/rmt',
      'bin/rmt.cmd',
      'plugin.json',
      'hooks.json',
      'hooks/stop-notify.js',
      'lib/start.js',
      'lib/status.js',
      'lib/handoff.js',
      'lib/notify.js',
      '.claude-plugin/plugin.json',
      '.claude-plugin/marketplace.json',
      '.codex-plugin/plugin.json',
      '.cursor-plugin/plugin.json',
      '.plugin/plugin.json',
      'assets/logo.svg',
      'docs/guide/README.md',
      'skills/start/SKILL.md',
      'skills/start/agents/openai.yaml',
      'skills/workflow-init/SKILL.md',
      'skills/workflow-init/templates/.agents/rules/antigravity.md',
      'skills/workflow-init/templates/.claude/agents/implementer.md',
      'skills/workflow-init/templates/.github/workflows/ci.yml',
      'README.md',
      'CHANGELOG.md',
      'LICENSE',
    ]) {
      assert.ok(packed.has(req), 'missing from npm pack: ' + req);
    }
    const excluded = /^(STATUS\.md|PLAN\.md|NICE_TO_HAVE\.md|\.remontoire\.json|\.github\/|\.claude\/|\.superpowers\/|docs\/superpowers\/|docs\/team\/|docs\/DECISIONS\.md|docs\/NICE_TO_HAVE\.md|test\/|scripts\/|tasks\/|worktrees\/|\.coord\/)/;
    for (const f of files) {
      assert.ok(!excluded.test(f), 'unexpected file in npm pack: ' + f);
    }
    const privatePat = new RegExp(['tessa' + 'lier', 'movement-' + 'wallpaper', '\\bDa' + 'vid\\b', 'Seb' + 'asti'].join('|'), 'i');
    for (const f of files) {
      if (f === 'LICENSE') continue;
      const body = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert.ok(!privatePat.test(body), 'private token in packed file: ' + f);
    }
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
