const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpRepo, runHook, runRmt } = require('./helpers');
const { loadConfig } = require('../lib/config');

const ROOT = path.resolve(__dirname, '..');

function repoWith(cfg, files = ['.eslintrc.json', 'eslint.config.js', '.prettierrc', 'biome.json', 'ruff.toml', '.flake8', '.stylelintrc', '.editorconfig', 'src/app.js']) {
  const repo = tmpRepo();
  if (cfg !== undefined) fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify(cfg));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), 'x\n');
  }
  return repo;
}

function edit(repo, tool, file, env = {}) {
  const key = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
  return runHook('guard-config', { tool_name: tool, cwd: repo, tool_input: { [key]: file } }, { RMT_DISABLED_HOOKS: '', ...env });
}

const denied = (r) => r.stdout.includes('deny');

test('guard.protectConfigs defaults to false and accepts true or a list', () => {
  assert.strictEqual(loadConfig(tmpRepo()).config.guard.protectConfigs, false);
  assert.strictEqual(loadConfig(repoWith({ guard: { protectConfigs: true } })).config.guard.protectConfigs, true);
  assert.deepStrictEqual(loadConfig(repoWith({ guard: { protectConfigs: ['a.cfg'] } })).config.guard.protectConfigs, ['a.cfg']);
});

test('off by default', () => {
  const repo = repoWith({});
  assert.strictEqual(edit(repo, 'Edit', path.join(repo, '.eslintrc.json')).stdout, '');
});

test('true protects the default list for every edit tool', () => {
  const repo = repoWith({ guard: { protectConfigs: true } });
  for (const f of ['.eslintrc.json', 'eslint.config.js', '.prettierrc', 'biome.json', 'ruff.toml', '.flake8', '.stylelintrc', '.editorconfig']) {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      const r = edit(repo, tool, path.join(repo, f));
      assert.ok(denied(r), tool + ' ' + f);
      assert.match(r.stdout, /fix the code/i);
      assert.match(r.stdout, /turn the guard off/i);
    }
  }
  assert.strictEqual(edit(repo, 'Edit', path.join(repo, 'src', 'app.js')).stdout, '');
});

test('relative paths and nested config files are covered', () => {
  const repo = repoWith({ guard: { protectConfigs: true } }, ['pkg/a/.prettierrc.json', 'pkg/a/index.js']);
  assert.ok(denied(edit(repo, 'Edit', 'pkg/a/.prettierrc.json')));
  assert.ok(denied(edit(repo, 'Edit', path.join(repo, 'pkg', 'a', '.prettierrc.json'))));
  assert.strictEqual(edit(repo, 'Edit', 'pkg/a/index.js').stdout, '');
});

test('creating a new file is allowed', () => {
  const repo = repoWith({ guard: { protectConfigs: true } }, []);
  assert.strictEqual(edit(repo, 'Write', path.join(repo, '.eslintrc.json')).stdout, '');
});

test('a list replaces the default globs', () => {
  const repo = repoWith({ guard: { protectConfigs: ['tsconfig.json', 'config/*.yml'] } }, ['tsconfig.json', 'config/a.yml', '.eslintrc.json']);
  assert.ok(denied(edit(repo, 'Edit', path.join(repo, 'tsconfig.json'))));
  assert.ok(denied(edit(repo, 'Edit', path.join(repo, 'config', 'a.yml'))));
  assert.strictEqual(edit(repo, 'Edit', path.join(repo, '.eslintrc.json')).stdout, '');
});

test('paths outside the repo and repos without config are allowed', () => {
  const repo = repoWith({ guard: { protectConfigs: true } });
  const other = repoWith(undefined);
  assert.strictEqual(edit(repo, 'Edit', path.join(other, '.eslintrc.json')).stdout, '');
  assert.strictEqual(edit(other, 'Edit', path.join(other, '.eslintrc.json')).stdout, '');
});

test('the off-switch disables it', () => {
  const repo = repoWith({ guard: { protectConfigs: true } });
  assert.strictEqual(edit(repo, 'Edit', path.join(repo, '.eslintrc.json'), { RMT_DISABLED_HOOKS: 'guard-config' }).stdout, '');
  const cfg = repoWith({ guard: { protectConfigs: true }, hooks: { disabled: ['guard-config'] } });
  assert.strictEqual(edit(cfg, 'Edit', path.join(cfg, '.eslintrc.json')).stdout, '');
});

test('malformed input is silent', () => {
  const r = runHook('guard-config', 'not json');
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(r.code, 0);
});

test('hooks.json registers it on the edit tools', () => {
  const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  const g = json.hooks.PreToolUse.find((m) => m.matcher === 'Edit|Write|MultiEdit|NotebookEdit');
  assert.match(g.hooks[0].command, /hooks\/guard-config\.js"$/);
});

test('rmt config validates guard.protectConfigs', () => {
  const repo = tmpRepo();
  const set = (v) => runRmt(['config', 'set', 'guard.protectConfigs', v], { cwd: repo });
  assert.strictEqual(set('true').code, 0);
  assert.strictEqual(set('["a.cfg"]').code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(repo, '.remontoire.json'), 'utf8')).guard.protectConfigs, ['a.cfg']);
  assert.strictEqual(set('"x"').code, 2);
  assert.strictEqual(set('[1]').code, 2);
});

test('a file in another repo is judged by its own repo config', () => {
  const on = repoWith({ guard: { protectConfigs: true } });
  const off = repoWith({});
  assert.ok(denied(edit(off, 'Edit', path.join(on, '.eslintrc.json'))));
  assert.strictEqual(edit(on, 'Edit', path.join(off, '.eslintrc.json')).stdout, '');
});
