const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tmpRoot, tmpRepo, runRmt } = require('./helpers');
const { installGitHook, gitHookState } = require('../lib/githook');

const BIN = path.join(__dirname, '..', 'bin');

function hooked(repo) {
  installGitHook(repo);
  return repo;
}

const USAGE = JSON.stringify({ five_hour: { utilization: 10 }, seven_day: { utilization: 20 } });

function fakeGh(dir, code) {
  const p = path.join(dir, 'fakegh.js');
  fs.writeFileSync(p, 'process.exit(' + code + ');\n');
  return p;
}

function configure(repo, mode) {
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ version: 1, git: { mode } }));
}

function env(extra = {}) {
  const home = tmpRoot();
  return { RMT_USAGE_JSON: USAGE, RMT_NO_KEYCHAIN: '1', HOME: home, USERPROFILE: home, PATH: BIN + path.delimiter + process.env.PATH, COORD_DIR: '', ANTHROPIC_API_KEY: '', RMT_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: '', CLAUDE_CONFIG_DIR: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_FOUNDRY: '', RMT_ON_NOTIFY: '', RMT_ON_STOP: '', ...extra };
}

test('all ok in a configured pr repo', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'pr');
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_GH: fakeGh(path.dirname(repo), 0) }) });
  assert.strictEqual(r.code, 0, r.stdout);
  const lines = r.stdout.trim().split('\n');
  assert.strictEqual(lines.length, 13);
  for (const l of lines) assert.match(l, /^OK   /);
  assert.match(lines[0], /^OK   node: /);
  assert.match(r.stdout, /^OK   base branch: main$/m);
  assert.match(lines[8], new RegExp('^OK   plugin version: ' + require('../plugin.json').version.replace(/\./g, '\\.')));
  assert.match(lines[9], /^OK   plugin id: rmt$/);
});

test('missing base branch fails with create hint', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'gitflow', base: 'develop' } }));
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_GH: fakeGh(path.dirname(repo), 0) }) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL base branch: develop does not exist, run git branch develop$/m);
});

test('missing config fails with run /workflow-init', () => {
  const repo = tmpRepo();
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_GH: fakeGh(path.dirname(repo), 0) }) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /FAIL config: .*run \/workflow-init/);
});

test('bad gh auth fails only in pr mode', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'pr');
  const gh = fakeGh(path.dirname(repo), 1);
  const bad = runRmt(['doctor'], { cwd: repo, env: env({ RMT_GH: gh }) });
  assert.strictEqual(bad.code, 1);
  assert.match(bad.stdout, /FAIL gh: /);
  configure(repo, 'local');
  const ok = runRmt(['doctor'], { cwd: repo, env: env({ RMT_GH: gh }) });
  assert.strictEqual(ok.code, 0, ok.stdout);
  assert.ok(!/gh:/.test(ok.stdout));
});

test('no usage fails with credentials path', () => {
  const repo = tmpRepo();
  configure(repo, 'local');
  const e = env({ RMT_USAGE_JSON: '' });
  const r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /FAIL usage: .*\.credentials\.json/);
  assert.ok(r.stdout.includes(path.join(e.HOME, '.claude', '.credentials.json')));
});

function lockedUsage(blockedMs, ageMin) {
  const home = tmpRoot();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  const cache = path.join(home, 'cache.json');
  const now = Date.now();
  const data = { five_hour: { utilization: 42, resets_at: null }, seven_day: { utilization: 7, resets_at: null } };
  fs.writeFileSync(cache, JSON.stringify({ at: now - ageMin * 60000, data, failingSince: now - 60000, blockedUntil: now + blockedMs, error: 'HTTP 429' }));
  return env({ RMT_USAGE_JSON: '', HOME: home, USERPROFILE: home, RMT_USAGE_URL: 'http://127.0.0.1:9/', RMT_USAGE_CACHE: cache });
}

test('lockout with no recent reading fails naming the endpoint', () => {
  const repo = tmpRepo();
  configure(repo, 'local');
  const r = runRmt(['doctor'], { cwd: repo, env: lockedUsage(120000, 20) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL usage: usage endpoint failing \(HTTP 429\), retry after \d\d:\d\d$/m);
});

test('lockout with a recent reading counts as readable', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  const r = runRmt(['doctor'], { cwd: repo, env: lockedUsage(120000, 5) });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   usage: readable \(endpoint failing, last reading 5 min old\)$/m);
});

test('no usage with API key names API billing', () => {
  const repo = tmpRepo();
  configure(repo, 'local');
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_USAGE_JSON: '', ANTHROPIC_API_KEY: 'sk-test' }) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /FAIL usage: API billing \(ANTHROPIC_API_KEY\): usage limits and autopilot do not apply/);
});

for (const v of ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_FOUNDRY']) {
  test('no usage with ' + v + ' names API billing', () => {
    const repo = tmpRepo();
    configure(repo, 'local');
    const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_USAGE_JSON: '', [v]: '1' }) });
    assert.strictEqual(r.code, 1);
    assert.ok(r.stdout.includes('FAIL usage: API billing (' + v + ')'), r.stdout);
  });
}

test('outside git: git repo FAIL, exit 1, no throw', () => {
  const dir = tmpRoot();
  const r = runRmt(['doctor'], { cwd: dir, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /FAIL git repo: /);
  assert.match(r.stdout, /FAIL coord dir: /);
  assert.strictEqual(r.stderr, '');
});

test('host antigravity skips usage check', () => {
  const repo = hooked(tmpRepo());
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, host: 'antigravity', git: { mode: 'local' } }));
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_USAGE_JSON: '' }) });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.ok(!/usage:/.test(r.stdout));
});

function budgetRepo(usage, extra = {}) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'local' }, usage, ...extra }));
  return repo;
}

test('doctor budget: off when limit is 0', () => {
  const r = runRmt(['doctor'], { cwd: budgetRepo({ sessionPct: 0 }), env: env({ RMT_SESSION_ID: 's1', AUTOPILOT_DIR: tmpRoot() }) });
  assert.match(r.stdout, /^OK   budget: off$/m);
});

test('doctor budget: no session id reports mode and limit only', () => {
  const r = runRmt(['doctor'], { cwd: budgetRepo({ sessionPct: 10 }), env: env({ AUTOPILOT_DIR: tmpRoot() }) });
  assert.match(r.stdout, /^OK   budget: pct limit 10 pts \(no session id, spend not checked\)$/m);
});

test('doctor budget: pct spend is an estimate in pts', () => {
  const r = runRmt(['doctor'], { cwd: budgetRepo({ sessionPct: 10 }), env: env({ RMT_SESSION_ID: 's1', AUTOPILOT_DIR: tmpRoot() }) });
  assert.match(r.stdout, /^OK   budget: pct 0 pts\/10 pts \(estimate\)$/m);
});

test('doctor budget: usd without cost file fails, with cost file ok', () => {
  const ap = tmpRoot();
  const repo = budgetRepo({ sessionUsd: 5 });
  const e = env({ ANTHROPIC_API_KEY: 'k', RMT_SESSION_ID: 's1', AUTOPILOT_DIR: ap });
  let r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.match(r.stdout, /^FAIL budget: usd unmeasured \(usd: install the status line, rmt statusline; pct: no usage reading\)$/m);
  assert.strictEqual(r.code, 1);
  fs.writeFileSync(path.join(ap, 's1.cost'), '1.5');
  r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.match(r.stdout, /^OK   budget: usd \$1\.50\/\$5\.00 \(estimate\)$/m);
});

test('host antigravity skips budget check', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, host: 'antigravity', git: { mode: 'local' } }));
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_USAGE_JSON: '' }) });
  assert.ok(!/budget:/.test(r.stdout));
});

test('doctor multi-repo line: off by default, on with the shared dir', () => {
  const repo = tmpRepo();
  configure(repo, 'local');
  let r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.match(r.stdout, /^OK   multi-repo: off$/m);
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'local' }, coord: { multiRepo: true } }));
  const sh = path.join(tmpRoot(), 'sh');
  r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_SHARED_DIR: sh }) });
  assert.match(r.stdout, /^OK   multi-repo: on .*shared dir .*sh/m);
});

function idEnv(files, repoFiles = {}) {
  const home = tmpRoot();
  for (const [f, v] of Object.entries(files)) {
    const p = path.join(home, '.claude', f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v));
  }
  const repo = tmpRepo();
  configure(repo, 'local');
  for (const [f, v] of Object.entries(repoFiles)) fs.writeFileSync(path.join(repo, '.claude', f), JSON.stringify(v));
  return { repo, e: env({ HOME: home, USERPROFILE: home }) };
}

test('doctor plugin id: ok in a clean env', () => {
  const { repo, e } = idEnv({});
  const r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.match(r.stdout, /^OK   plugin id: rmt$/m);
});

test('doctor plugin id: old id in user settings fails', () => {
  const { repo, e } = idEnv({ 'settings.json': { enabledPlugins: { 'remontoire@remontoire': true } } });
  const r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL plugin id: old plugin id in .*settings\.json \(enabledPlugins remontoire@remontoire\): \/plugin uninstall remontoire@remontoire, then \/plugin install rmt@remontoire$/m);
});

test('doctor plugin id: old id in installed_plugins.json fails', () => {
  const { repo, e } = idEnv({ 'plugins/installed_plugins.json': { plugins: { 'remontoire@remontoire': [{}] } } });
  const r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.match(r.stdout, /^FAIL plugin id: old plugin id in .*installed_plugins\.json \(.*remontoire@remontoire\).*\/plugin install rmt@remontoire/m);
});

test('doctor plugin id: old permission rule in repo settings.local.json fails', () => {
  const { repo, e } = idEnv({}, { 'settings.local.json': { permissions: { allow: ['Skill(remontoire:doctor)'] } } });
  const r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL plugin id: old plugin id in .*settings\.local\.json \(permission Skill\(remontoire:doctor\)\): rename remontoire: permission rules to rmt:$/m);
});

test('doctor plugin id: invalid JSON settings is ignored', () => {
  const { repo, e } = idEnv({ 'settings.json': '{ nope' });
  const r = runRmt(['doctor'], { cwd: repo, env: e });
  assert.match(r.stdout, /^OK   plugin id: rmt$/m);
});

test('hosts without claude skips usage, budget and plugin id checks', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, hosts: ['codex'], git: { mode: 'local' } }));
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_USAGE_JSON: '' }) });
  assert.ok(!/usage:/.test(r.stdout));
  assert.ok(!/budget:/.test(r.stdout));
  assert.ok(!/plugin id:/.test(r.stdout));
});

test('host both still runs the usage and budget checks', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, host: 'both', git: { mode: 'local' } }));
  const r = runRmt(['doctor'], { cwd: repo, env: env({ RMT_USAGE_JSON: '' }) });
  assert.match(r.stdout, /usage:/);
  assert.match(r.stdout, /budget:/);
});

test('git hook line: missing fails with rmt init', () => {
  const repo = tmpRepo();
  configure(repo, 'local');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL git hook: .*rmt init$/m);
});

test('git hook line: ours with rmt on PATH is ok', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.match(r.stdout, /^OK   git hook: /m);
});

test('git hook line: ours without rmt on PATH fails', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  const names = ['rmt', 'rmt.cmd', 'rmt.exe', 'rmt.bat'];
  const clean = process.env.PATH.split(path.delimiter).filter((d) => !names.some((n) => fs.existsSync(path.join(d, n)))).join(path.delimiter);
  const r = runRmt(['doctor'], { cwd: repo, env: env({ PATH: clean }) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL git hook: rmt not on PATH/m);
});

test('git hook line: stale hook of ours fails', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  fs.writeFileSync(gitHookState(repo).path, '#!/bin/sh\n# rmt guard-commit\ncommand -v rmt >/dev/null 2>&1 || exit 0\nrmt guard-commit --msg-file "$1"\n');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL git hook: commit-msg hook is outdated, run rmt init$/m);
});

test('git hook line: rmt on PATH that does not run fails', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fakermt-'));
  fs.writeFileSync(path.join(bin, 'rmt'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'rmt.cmd'), '@exit /b 1\r\n');
  const r = runRmt(['doctor'], { cwd: repo, env: env({ PATH: bin + path.delimiter + process.env.PATH }) });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL git hook: rmt on PATH does not run \(dangling shim\?\), reinstall: npm install -g remontoire$/m);
});

test('git hook line: foreign hook fails unless it calls rmt guard-commit', () => {
  const repo = tmpRepo();
  configure(repo, 'local');
  const p = gitHookState(repo).path;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, '#!/bin/sh\necho hi\n');
  let r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.match(r.stdout, /^FAIL git hook: /m);
  fs.writeFileSync(p, '#!/bin/sh\nrmt guard-commit --msg-file "$1"; [ $? -ne 2 ] || exit 1\n');
  r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.match(r.stdout, /^OK   git hook: /m);
});

const PKG = path.join(__dirname, '..');
const PKG_VERSION = JSON.parse(fs.readFileSync(fs.existsSync(path.join(PKG, 'plugin.json')) ? path.join(PKG, 'plugin.json') : path.join(PKG, '.claude-plugin', 'plugin.json'), 'utf8')).version;

function versionRun(entry) {
  const { repo, e } = idEnv(entry ? { 'plugins/installed_plugins.json': { plugins: { 'rmt@remontoire': [entry] } } } : {});
  return runRmt(['doctor'], { cwd: repo, env: e });
}

test('doctor plugin version: ok without installed_plugins.json', () => {
  const r = versionRun(null);
  assert.ok(r.stdout.includes('OK   plugin version: ' + PKG_VERSION), r.stdout);
});

test('doctor plugin version: installed version mismatch fails', () => {
  const r = versionRun({ scope: 'user', version: '0.0.1' });
  assert.strictEqual(r.code, 1);
  assert.ok(r.stdout.includes('FAIL plugin version: installed plugin 0.0.1, rmt ' + PKG_VERSION + ': run /plugin update rmt@remontoire'), r.stdout);
});

test('doctor plugin version: same version, different commit fails', () => {
  const r = versionRun({ scope: 'user', version: PKG_VERSION, gitCommitSha: '0000000000000000000000000000000000000000' });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL plugin version: installed plugin at 0000000, rmt at [0-9a-f]{7} \(same version /m);
});

test('doctor plugin version: same version and commit is ok', () => {
  const head = require('../lib/git').git(PKG, ['rev-parse', 'HEAD']);
  const r = versionRun({ scope: 'user', version: PKG_VERSION, gitCommitSha: head });
  assert.ok(r.stdout.includes('OK   plugin version: ' + PKG_VERSION), r.stdout);
});

function statusRepo(text) {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  if (text !== null) fs.writeFileSync(path.join(repo, 'STATUS.md'), text);
  return repo;
}

test('doctor flags a messy STATUS.md', () => {
  const repo = statusRepo('IN_PROGRESS\n- HANDOFF a 2026-12-09: x\n- 2026-12-09: y\n');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL status file: 1 legacy handoff lines, run rmt status tidy$/m);
});

test('doctor ok for a clean STATUS.md', () => {
  const repo = statusRepo('IN_PROGRESS\nHANDOFF a 2026-12-09: x\n- 2026-12-09: y\n');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   status file: clean$/m);
});

test('doctor flags old AGENTS.md wording', () => {
  const repo = statusRepo(null);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'write a handoff of at most 5 lines at the top\n');
  let r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL AGENTS\.md handoff text: old hand-edit STATUS rules; replace with the text printed by rmt doctor --agents-text, or run \/rmt:upgrade$/m);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'rmt handoff only\n');
  r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   AGENTS\.md handoff text: current$/m);
});

function templatesRepo(templates) {
  const repo = statusRepo(null);
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'local' }, state: templates ? { templates } : {} }));
  return repo;
}

test('doctor templates current', () => {
  const repo = templatesRepo({ version: require('../package.json').version });
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   templates: current$/m);
});

test('doctor templates old', () => {
  const repo = templatesRepo({ version: '1.0.0' });
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   templates: from 1\.0\.0, run \/rmt:upgrade$/m);
});

test('doctor templates newer', () => {
  const repo = templatesRepo({ version: '99.0.0' });
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.match(r.stdout, /^OK   templates: from 99\.0\.0, newer than this plugin; update the plugin$/m);
});

test('doctor templates unknown', () => {
  const repo = templatesRepo(null);
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   templates: unknown version, run \/rmt:upgrade$/m);
});

test('doctor --agents-text prints the replacement', () => {
  const r = runRmt(['doctor', '--agents-text'], { cwd: tmpRepo(), env: env() });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, require('../lib/statusfile').AGENTS_STATUS_TEXT + '\n');
});

function privateRepo(extra = {}) {
  const repo = hooked(tmpRepo());
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify({ version: 1, git: { mode: 'local' }, state: { private: true, ...extra } }));
  return repo;
}

const EXCLUDE = '# remontoire private notes\n/STATUS.md\n/PLAN.md\n/QUESTIONS.md\n/docs/STATUS_ARCHIVE.md\n/DECISIONS.md\n/NICE_TO_HAVE.md\n/docs/specs/\n/docs/superpowers/\n';

test('doctor private notes: absent when state.private is off', () => {
  const repo = hooked(tmpRepo());
  configure(repo, 'local');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.doesNotMatch(r.stdout, /private notes/);
});

test('doctor private notes: clean passes', () => {
  const repo = privateRepo();
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), EXCLUDE);
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^OK   private notes: .+$/m);
});

test('doctor private notes: a tracked private file fails with the git rm hint', () => {
  const repo = privateRepo();
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), EXCLUDE);
  fs.mkdirSync(path.join(repo, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'PLAN.md'), 'p\n');
  fs.writeFileSync(path.join(repo, 'docs', 'specs', 's.md'), 's\n');
  require('child_process').execFileSync('git', ['-C', repo, 'add', '-f', 'PLAN.md', 'docs/specs/s.md'], { stdio: 'ignore' });
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL private notes: .*tracked.*git rm -r --cached -- PLAN\.md docs\/specs\/$/m);
});

test('doctor private notes: an unignored private path fails with the init hint', () => {
  const repo = privateRepo();
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '/STATUS.md\n/PLAN.md\n');
  const r = runRmt(['doctor'], { cwd: repo, env: env() });
  assert.strictEqual(r.code, 1);
  assert.match(r.stdout, /^FAIL private notes: QUESTIONS\.md.*docs\/specs\/.* not ignored, run rmt init$/m);
  assert.doesNotMatch(r.stdout.match(/^FAIL private notes: .*$/m)[0], /STATUS\.md,|\/PLAN/);
});

function hookStateCase(pins, stateFiles, board) {
  const repo = hooked(tmpRepo());
  configure(repo, 'pr');
  const root = tmpRoot();
  const coord = path.join(root, 'coord');
  const state = path.join(root, 'state');
  fs.mkdirSync(path.join(coord, 'sids'), { recursive: true });
  fs.mkdirSync(path.join(coord, 'sessions'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  for (const [sid, who] of Object.entries(pins)) fs.writeFileSync(path.join(coord, 'sids', sid), who + '\n');
  for (const who of board) fs.writeFileSync(path.join(coord, 'sessions', who), who + ' | x | y | z\n');
  for (const f of stateFiles) fs.writeFileSync(path.join(state, f), '1');
  return runRmt(['doctor'], { cwd: repo, env: env({ RMT_GH: fakeGh(path.dirname(repo), 0), COORD_DIR: coord, BROADCAST_STATE: state }) });
}

test('session with a pin and hook state raises no warning', () => {
  const r = hookStateCase({ s1: 'alpha' }, ['s1.seen'], ['alpha']);
  assert.strictEqual(r.code, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /^WARN /m);
  assert.match(r.stdout, /^OK   session hooks: all 1 board sessions/m);
});

test('session with a pin and no hook state warns without failing', () => {
  const r = hookStateCase({ s1: 'alpha' }, [], ['alpha']);
  assert.strictEqual(r.code, 0, r.stdout);
  assert.match(r.stdout, /^WARN session hooks: alpha: no remontoire hook has run in this session; its harness is not loading the plugin hooks/m);
});

test('a name with a stale pin and a hooked pin raises no warning', () => {
  const r = hookStateCase({ s0: 'alpha', s1: 'alpha' }, ['s1.seq'], ['alpha']);
  assert.strictEqual(r.code, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /^WARN /m);
});

test('pin for a session not on the board is ignored', () => {
  const r = hookStateCase({ s1: 'ghost' }, [], []);
  assert.strictEqual(r.code, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /ghost/);
});
