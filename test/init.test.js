const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { tmpRepo, runRmt } = require('./helpers');
const { render, plan, configFor, renderHash } = require('../lib/init');

const TEMPLATES = path.join(__dirname, '..', 'skills', 'workflow-init', 'templates');

const ANSWERS = {
  project: 'Demo project',
  testCommand: 'npm test',
  mode: 'pr',
  base: 'main',
  merge: 'human',
  coordination: true,
  plannerModel: 'opus',
  workerModel: 'sonnet',
  ci: true,
  docsOnProtected: false,
};

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out;
}

function setup(answers = {}) {
  const repo = tmpRepo();
  const file = path.join(path.dirname(repo), 'answers.json');
  fs.writeFileSync(file, JSON.stringify({ ...ANSWERS, ...answers }));
  return { repo, file };
}

function apply(repo, file) {
  return runRmt(['init', file, '--apply'], { cwd: repo });
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

test('render substitutes and drops false if-blocks', () => {
  const t = 'a {{project}} b\n{{#if coordination}}coord\n{{/if}}{{#if ci}}ci{{/if}}end';
  assert.strictEqual(render(t, { project: 'X', coordination: false, ci: true }), 'a X b\nciend');
  assert.strictEqual(render('{{#if a}}1{{/if}}', { a: true }), '1');
});

test('plan on empty repo creates every template file', () => {
  const { repo } = setup();
  const p = plan(repo, { ...ANSWERS, reReviewer: true });
  assert.deepStrictEqual(p.create.slice().sort(), walk(TEMPLATES).sort());
  assert.deepStrictEqual(p.conflicts, []);
  assert.ok(p.settingsMerge.permissions.allow.includes('Bash(rmt:*)'));
});

test('plan omits ci.yml when ci is false', () => {
  const { repo } = setup();
  assert.ok(!plan(repo, { ...ANSWERS, ci: false }).create.includes('.github/workflows/ci.yml'));
});

test('without --apply prints the plan and writes nothing', () => {
  const { repo, file } = setup();
  const r = runRmt(['init', file], { cwd: repo });
  assert.strictEqual(r.code, 0);
  assert.ok(r.stdout.includes('AGENTS.md'));
  assert.ok(!fs.existsSync(path.join(repo, 'AGENTS.md')));
});

test('apply writes files and config', () => {
  const { repo, file } = setup();
  const r = apply(repo, file);
  assert.strictEqual(r.code, 0);
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes('Demo project'));
  assert.ok(agents.includes('rmt land'));
  assert.ok(agents.includes('Coordination'));
  assert.ok(!agents.includes('{{'));
  assert.ok(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8').startsWith('@AGENTS.md'));
  assert.ok(fs.readFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'utf8').includes('npm test'));
  assert.ok(fs.readFileSync(path.join(repo, '.claude', 'agents', 'implementer.md'), 'utf8').includes('model: sonnet'));
  assert.ok(fs.readFileSync(path.join(repo, '.claude', 'agents', 'reviewer.md'), 'utf8').includes('model: opus'));
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'rules', 'antigravity.md')));
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'agents', 'implementer.md')));
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'agents', 'reviewer.md')));
  const cfg = readJson(path.join(repo, '.remontoire.json'));
  assert.deepStrictEqual(cfg.hosts, ['claude', 'antigravity']);
  assert.strictEqual(cfg.git.mode, 'pr');
  assert.strictEqual(cfg.git.merge, 'human');
  assert.strictEqual(cfg.git.base, 'main');
  assert.deepStrictEqual(cfg.git.allowOnProtected, []);
});

test('coordination true tells agents which lock names to use', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes('coord.locks.local'));
  assert.ok(agents.includes('rmt coord claim'));
});

test('coordination false drops the Coordination section', () => {
  const { repo, file } = setup({ coordination: false });
  apply(repo, file);
  assert.ok(!fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes('rmt coord'));
});

test('AGENTS.md rules for local mode never tell agents to push', () => {
  const t = fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8');
  const a = { project: 'X', base: 'main', merge: 'manual', coordination: true };
  const local = render(t, { ...a, mode: 'local' });
  assert.match(local, /Never push, pull from or publish to any remote/);
  assert.doesNotMatch(local, /then push|after the push|Pull first|other than `origin`/);
  const pr = render(t, { ...a, mode: 'pr' });
  assert.match(pr, /Pull first, stage only your own files/);
  assert.match(pr, /commit, then push/);
  assert.match(pr, /after the push/);
  assert.match(pr, /push to a remote other than `origin`/);
});

test('local mode writes docs allow list', () => {
  const { repo, file } = setup({ mode: 'local' });
  apply(repo, file);
  const cfg = readJson(path.join(repo, '.remontoire.json'));
  assert.strictEqual(cfg.git.mode, 'local');
  assert.deepStrictEqual(cfg.git.allowOnProtected, ['**/*.md', 'docs/**', '.remontoire.json', '.claude/**', '.agents/**', '.gitignore']);
});

test('antigravity model answers write models.antigravity and AGENTS.md line', () => {
  const { repo, file } = setup({ agyHigh: 'gemini-4-neon-high', agyMedium: 'inherit', agyLow: 'gemini-3.8-flash-low' });
  apply(repo, file);
  const cfg = readJson(path.join(repo, '.remontoire.json'));
  assert.deepStrictEqual(cfg.models.antigravity, { low: 'gemini-3.8-flash-low', medium: 'inherit', high: 'gemini-4-neon-high' });
  assert.ok(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes('Antigravity tiers: high `gemini-4-neon-high`, medium `inherit`, low `gemini-3.8-flash-low`'));
});

test('no antigravity model answers leaves models.antigravity unset', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const cfg = readJson(path.join(repo, '.remontoire.json'));
  assert.strictEqual(cfg.models.antigravity, undefined);
  assert.ok(!fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes('Antigravity tiers'));
});

test('explicit protected answer overrides the computed list', () => {
  const { repo, file } = setup({ mode: 'local', base: 'dev', protected: ['dev', 'main'] });
  apply(repo, file);
  assert.deepStrictEqual(readJson(path.join(repo, '.remontoire.json')).git.protected, ['dev', 'main']);
});

test('apply creates the status archive and the rotation rule', () => {
  const { repo, file } = setup();
  apply(repo, file);
  assert.ok(fs.readFileSync(path.join(repo, 'docs', 'STATUS_ARCHIVE.md'), 'utf8').startsWith('# Status archive'));
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.match(agents, /older lines in `docs\/STATUS_ARCHIVE\.md`/);
  assert.match(agents, /rmt status add .*\n[\s\S]*rmt handoff --done/);
});

test('gitflow protects base and main', () => {
  const { repo, file } = setup({ mode: 'gitflow', base: 'develop' });
  apply(repo, file);
  assert.deepStrictEqual(readJson(path.join(repo, '.remontoire.json')).git.protected, ['develop', 'main']);
});

test('docsOnProtected writes docs allow list in pr mode', () => {
  const { repo, file } = setup({ docsOnProtected: true });
  apply(repo, file);
  assert.strictEqual(readJson(path.join(repo, '.remontoire.json')).git.allowOnProtected.length, 6);
});

test('existing AGENTS.md is a conflict and is untouched', () => {
  const { repo, file } = setup();
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'mine\n');
  const p = plan(repo, ANSWERS);
  assert.deepStrictEqual(p.conflicts, ['AGENTS.md']);
  assert.ok(!p.create.includes('AGENTS.md'));
  apply(repo, file);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), 'mine\n');
  assert.ok(fs.existsSync(path.join(repo, 'STATUS.md')));
});

test('settings merge keeps existing allow entries and adds Bash(rmt:*) once', () => {
  const { repo, file } = setup();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(
    path.join(repo, '.claude', 'settings.json'),
    JSON.stringify({ model: 'x', permissions: { allow: ['Bash(ls:*)'], deny: ['Bash(rm:*)'] } })
  );
  apply(repo, file);
  apply(repo, file);
  const s = readJson(path.join(repo, '.claude', 'settings.json'));
  assert.deepStrictEqual(s.permissions.allow, ['Bash(ls:*)', 'Bash(rmt:*)']);
  assert.deepStrictEqual(s.permissions.deny, ['Bash(rm:*)']);
  assert.strictEqual(s.model, 'x');
});

test('gitignore lines appended once', () => {
  const { repo, file } = setup();
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/');
  apply(repo, file);
  apply(repo, file);
  const lines = fs.readFileSync(path.join(repo, '.gitignore'), 'utf8').split('\n');
  assert.strictEqual(lines.filter((l) => l === 'worktrees/').length, 1);
  assert.strictEqual(lines.filter((l) => l === '.coord/').length, 1);
  assert.strictEqual(lines.filter((l) => l === '.remontoire.local.json').length, 1);
  assert.ok(lines.includes('node_modules/'));
});

test('no template contains adb, gradle, kinematics, movement or emulator', () => {
  const files = walk(TEMPLATES);
  assert.ok(files.length > 0);
  for (const f of files) {
    const txt = fs.readFileSync(path.join(TEMPLATES, f), 'utf8').replace(/gradle\/actions\/setup-gradle@v4|stackGradle/g, '');
    assert.ok(!/adb|gradle|kinematics|movement|emulator/i.test(txt), f);
  }
});

test('existing .claude/remontoire.json marks the repo initialised and is untouched', () => {
  const { repo, file } = setup();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), '{"git":{"mode":"local"}}');
  const p = plan(repo, ANSWERS);
  assert.strictEqual(p.initialised, true);
  assert.strictEqual(p.configPath, '.claude/remontoire.json');
  assert.deepStrictEqual(p.conflicts, []);
  apply(repo, file);
  assert.strictEqual(fs.readFileSync(path.join(repo, '.claude', 'remontoire.json'), 'utf8'), '{"git":{"mode":"local"}}');
  assert.ok(!fs.existsSync(path.join(repo, '.remontoire.json')));
});

test('existing root .remontoire.json marks the repo initialised and is untouched', () => {
  const { repo, file } = setup();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), '{"host":"claude"}');
  const p = plan(repo, ANSWERS);
  assert.strictEqual(p.initialised, true);
  assert.deepStrictEqual(p.conflicts, []);
  apply(repo, file);
  assert.strictEqual(fs.readFileSync(path.join(repo, '.remontoire.json'), 'utf8'), '{"host":"claude"}');
});

test('initialised repo lists config keys missing from an older config', () => {
  const { repo } = setup();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, host: 'claude', coord: { multiRepo: false } }));
  const p = plan(repo, ANSWERS);
  assert.ok(p.missingKeys.includes('coord.locks.shared'));
  assert.ok(p.missingKeys.includes('coord.locks.ttl'));
  assert.ok(p.missingKeys.includes('state.archive'));
  assert.ok(!p.missingKeys.includes('host'));
  assert.ok(!p.missingKeys.includes('coord.multiRepo'));
});

test('fresh repo reports no missing config keys', () => {
  const { repo } = setup();
  assert.deepStrictEqual(plan(repo, ANSWERS).missingKeys, []);
});

test('host antigravity scaffolds .agents and skips CLAUDE.md and .claude', () => {
  const { repo, file } = setup({ host: 'antigravity', reReviewer: true });
  const p = plan(repo, { ...ANSWERS, host: 'antigravity', reReviewer: true });
  assert.strictEqual(p.settingsMerge, null);
  assert.strictEqual(p.conflicts.length, 0);
  apply(repo, file);
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'rules', 'antigravity.md')));
  assert.ok(fs.existsSync(path.join(repo, '.agents', 'agents', 're-reviewer.md')));
  assert.ok(!fs.existsSync(path.join(repo, 'CLAUDE.md')));
  assert.ok(!fs.existsSync(path.join(repo, '.claude')));
  assert.deepStrictEqual(readJson(path.join(repo, '.remontoire.json')).hosts, ['antigravity']);
});

test('host claude scaffolds CLAUDE.md and .claude and skips .agents', () => {
  const { repo, file } = setup({ host: 'claude' });
  apply(repo, file);
  assert.ok(fs.existsSync(path.join(repo, 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(repo, '.claude', 'agents', 'implementer.md')));
  assert.ok(!fs.existsSync(path.join(repo, '.agents')));
  assert.deepStrictEqual(readJson(path.join(repo, '.remontoire.json')).hosts, ['claude']);
});

test('hosts codex scaffolds only AGENTS.md style files', () => {
  const { repo } = setup();
  const p = plan(repo, { ...ANSWERS, hosts: ['codex'], reReviewer: true });
  assert.ok(p.create.includes('AGENTS.md'));
  assert.ok(!p.create.includes('CLAUDE.md'));
  assert.ok(!p.create.some((f) => f.startsWith('.claude/') || f.startsWith('.agents/')));
  assert.strictEqual(p.settingsMerge, null);
});

test('configFor emits hosts and no host', () => {
  const c = configFor({ ...ANSWERS, hosts: ['claude', 'codex'] });
  assert.deepStrictEqual(c.hosts, ['claude', 'codex']);
  assert.ok(!('host' in c));
  assert.deepStrictEqual(configFor({ ...ANSWERS, host: 'claude' }).hosts, ['claude']);
  assert.deepStrictEqual(configFor(ANSWERS).hosts, ['claude', 'antigravity']);
});

test('malformed settings.json is a conflict and is untouched', () => {
  for (const bad of ['{not json', '[1]']) {
    const { repo, file } = setup();
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), bad);
    assert.deepStrictEqual(plan(repo, ANSWERS).conflicts, ['.claude/settings.json']);
    assert.strictEqual(apply(repo, file).code, 0);
    assert.strictEqual(fs.readFileSync(path.join(repo, '.claude', 'settings.json'), 'utf8'), bad);
  }
});

test('init writes version 1 first', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const cfg = readJson(path.join(repo, '.remontoire.json'));
  assert.strictEqual(cfg.version, 1);
  assert.strictEqual(Object.keys(cfg)[0], 'version');
});

test('re-reviewer.md takes its model from lowModel', () => {
  const { repo, file } = setup({ reReviewer: true, lowModel: 'sonnet' });
  apply(repo, file);
  const agent = fs.readFileSync(path.join(repo, '.claude', 'agents', 're-reviewer.md'), 'utf8');
  assert.match(agent, /^model: sonnet$/m);
});

test('rendered AGENTS.md and reviewer agents carry the READY_AFTER_FIXES rule', () => {
  const { repo, file } = setup({ reReviewer: true });
  apply(repo, file);
  assert.ok(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes('READY_AFTER_FIXES'));
  for (const dir of ['.claude', '.agents']) {
    for (const name of ['reviewer.md', 're-reviewer.md']) {
      assert.ok(fs.readFileSync(path.join(repo, dir, 'agents', name), 'utf8').includes('READY_AFTER_FIXES'));
    }
  }
});

test('reReviewer false: no re-reviewer agent and no routing rule', () => {
  const { repo, file } = setup({ reReviewer: false });
  assert.ok(!plan(repo, { ...ANSWERS, reReviewer: false }).create.includes('.claude/agents/re-reviewer.md'));
  assert.ok(!plan(repo, ANSWERS).create.includes('.claude/agents/re-reviewer.md'));
  apply(repo, file);
  assert.ok(!fs.existsSync(path.join(repo, '.claude', 'agents', 're-reviewer.md')));
  assert.ok(!fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes('re-reviewer'));
});

test('reReviewer true: re-reviewer.md created with model haiku and AGENTS.md has the routing rule', () => {
  const { repo, file } = setup({ reReviewer: true });
  assert.ok(plan(repo, { ...ANSWERS, reReviewer: true }).create.includes('.claude/agents/re-reviewer.md'));
  apply(repo, file);
  const agent = fs.readFileSync(path.join(repo, '.claude', 'agents', 're-reviewer.md'), 'utf8');
  assert.ok(agent.includes('model: haiku'));
  assert.ok(agent.includes('tools: Read, Grep, Glob, Bash'));
  assert.ok(agent.includes('NOT ADDRESSED'));
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes('re-reviewer'));
  assert.ok(agents.includes('under about 100 changed lines'));
});

test('reReviewer true: existing re-reviewer.md is a conflict', () => {
  const { repo } = setup();
  fs.mkdirSync(path.join(repo, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'agents', 're-reviewer.md'), 'mine');
  const p = plan(repo, { ...ANSWERS, reReviewer: true });
  assert.ok(p.conflicts.includes('.claude/agents/re-reviewer.md'));
  assert.ok(!p.create.includes('.claude/agents/re-reviewer.md'));
});

test('plan creates docs/specs/_TEMPLATE.md and scaffold carries design-first rules', () => {
  const { repo, file } = setup();
  assert.ok(plan(repo, ANSWERS).create.includes('docs/specs/_TEMPLATE.md'));
  apply(repo, file);
  const specTpl = fs.readFileSync(path.join(repo, 'docs', 'specs', '_TEMPLATE.md'), 'utf8');
  for (const h of ['## Intent', '## Design', '## Rubric', '## Edge cases', '## Open questions']) {
    assert.ok(specTpl.includes(h), h);
  }
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes('Where things live'));
  assert.match(agents, /0 warnings/i);
  assert.ok(agents.includes('agree only after you have checked the reasoning yourself.'));
  assert.ok(agents.includes('READY') && agents.includes('NOT READY'));
  const ctx = fs.readFileSync(path.join(repo, 'docs', 'AGENT_CONTEXT.md'), 'utf8');
  assert.ok(ctx.includes('Where things live'));
  assert.match(ctx, /0 warnings/i);
  for (const rev of [
    path.join(repo, '.claude', 'agents', 'reviewer.md'),
    path.join(repo, '.agents', 'agents', 'reviewer.md'),
  ]) {
    const txt = fs.readFileSync(rev, 'utf8');
    assert.match(txt, /Design check/i);
    assert.ok(txt.includes('READY') && txt.includes('NOT READY'));
  }
});

test('rules document chained gates, exit codes, skill passes and the python worktree note', () => {
  const read = (a) => {
    const { repo, file } = setup(a);
    apply(repo, file);
    return [fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), fs.readFileSync(path.join(repo, 'docs', 'AGENT_CONTEXT.md'), 'utf8')];
  };
  const [agents, ctx] = read({ stack: 'python' });
  assert.match(agents, /may chain commands \(`a && b && c`/);
  assert.match(agents, /rmt goal done` runs it and keeps the exit code/);
  assert.match(agents, /--max-warnings 0/);
  assert.ok(!/rmt goal done/.test(ctx));
  assert.match(ctx, /never pipe gate output through `tail`/);
  assert.match(ctx, /say so in Concerns/);
  assert.match(ctx, /PYTHONPATH=\$PWD\/src/);
  assert.ok(!/PYTHONPATH/.test(read({ stack: 'node' })[1]));
});

test('AGENTS.md template step 3 sets a session goal with the test command', () => {
  const tpl = fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8');
  const out = render(tpl, { project: 'X', testCommand: 'npm test' });
  assert.ok(out.includes('rmt goal set'));
  assert.ok(out.includes('--check "npm test"'));
  assert.ok(out.includes('rmt goal done'));
});

test('dry run on an initialised repo reports only real changes', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const r = runRmt(['init', file], { cwd: repo });
  assert.strictEqual(r.code, 0);
  assert.match(r.stdout, /Already initialised \(\.remontoire\.json found\)\./);
  assert.doesNotMatch(r.stdout, /Would create|Created:|Conflicts|Settings merge|Also:|Drift|gitignore/);
});

test('settings merge and gitignore are reported only when they would change', () => {
  const { repo, file } = setup();
  fs.writeFileSync(path.join(repo, '.gitignore'), 'worktrees/\n');
  let r = runRmt(['init', file], { cwd: repo });
  assert.match(r.stdout, /Settings merge: .*Bash\(rmt:\*\)/);
  assert.match(r.stdout, /\.gitignore lines \.coord\/, \.remontoire\.local\.json\r?$/m);
  apply(repo, file);
  const settings = path.join(repo, '.claude', 'settings.json');
  const before = fs.statSync(settings).mtimeMs;
  assert.strictEqual(plan(repo, ANSWERS).settingsChanged, false);
  assert.deepStrictEqual(plan(repo, ANSWERS).ignoreMissing, []);
  apply(repo, file);
  assert.strictEqual(fs.statSync(settings).mtimeMs, before);
  r = runRmt(['init', file], { cwd: repo });
  assert.doesNotMatch(r.stdout, /Settings merge|gitignore/);
});

test('empty create and conflicts lists print no heading', () => {
  const { repo, file } = setup();
  let r = runRmt(['init', file], { cwd: repo });
  assert.match(r.stdout, /Would create:/);
  assert.doesNotMatch(r.stdout, /Conflicts/);
  apply(repo, file);
  r = runRmt(['init', file], { cwd: repo });
  assert.doesNotMatch(r.stdout, /Would create:|Conflicts/);
});

test('initialised repo: missing files are created, existing ones are drift, never conflicts', () => {
  const { repo, file } = setup();
  apply(repo, file);
  fs.unlinkSync(path.join(repo, 'QUESTIONS.md'));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'mine\n');
  const p = plan(repo, ANSWERS);
  assert.deepStrictEqual(p.create, ['QUESTIONS.md']);
  assert.deepStrictEqual(p.drift, ['AGENTS.md']);
  assert.deepStrictEqual(p.conflicts, []);
  const r = runRmt(['init', file], { cwd: repo });
  assert.match(r.stdout, /Would create:\r?\n  QUESTIONS\.md/);
  assert.match(r.stdout, /Drift from current templates:\r?\n  AGENTS\.md .*\(run \/rmt:upgrade\)/);
  apply(repo, file);
  assert.ok(fs.existsSync(path.join(repo, 'QUESTIONS.md')));
  assert.strictEqual(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), 'mine\n');
});

test('drift ignores CRLF line endings', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const f = path.join(repo, 'AGENTS.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r?\n/g, '\r\n'));
  assert.deepStrictEqual(plan(repo, ANSWERS).drift, []);
});

test('--render in an initialised repo renders the drifted files', () => {
  const { repo, file } = setup();
  apply(repo, file);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'mine\n');
  const out = path.join(path.dirname(repo), 'rendered');
  const r = runRmt(['init', file, '--render', out], { cwd: repo });
  assert.strictEqual(r.code, 0);
  assert.match(fs.readFileSync(path.join(out, 'AGENTS.md'), 'utf8'), /Demo project/);
  assert.deepStrictEqual(fs.readdirSync(out), ['AGENTS.md']);
});

test('configFor writes usage budgets only when answered', () => {
  const { configFor } = require('../lib/init');
  assert.deepStrictEqual(configFor({ ...ANSWERS, sessionUsd: 3, sessionPct: 0 }).usage, { sessionUsd: 3, sessionPct: 0 });
  assert.strictEqual('usage' in configFor(ANSWERS), false);
});

test('statusLine set merges rmt statusline; wrap wraps the existing command', () => {
  const { repo } = setup();
  assert.deepStrictEqual(plan(repo, { ...ANSWERS, statusLine: 'set' }).settingsMerge.statusLine, { type: 'command', command: 'rmt statusline' });
  const w = plan(repo, { ...ANSWERS, statusLine: 'wrap', statusLineExisting: 'bash ~/sl.sh' });
  assert.deepStrictEqual(w.settingsMerge.statusLine, { type: 'command', command: "rmt statusline -- 'bash ~/sl.sh'" });
  assert.strictEqual('statusLine' in plan(repo, { ...ANSWERS, statusLine: 'skip' }).settingsMerge, false);
});

test('wrap writes the existing command as one single-quoted argument', () => {
  const { repo } = setup();
  const w = plan(repo, { ...ANSWERS, statusLine: 'wrap', statusLineExisting: `node "C:/Program Files/x.js" | cat` });
  assert.strictEqual(w.settingsMerge.statusLine.command, `rmt statusline -- 'node "C:/Program Files/x.js" | cat'`);
  const q = plan(repo, { ...ANSWERS, statusLine: 'wrap', statusLineExisting: `echo 'hi'` });
  assert.strictEqual(q.settingsMerge.statusLine.command, `rmt statusline -- 'echo '\\''hi'\\'''`);
});

test('wrapped status line keeps its pipe end to end through bash', (ctx) => {
  const probe = spawnSync('bash', ['-c', 'true']);
  if (probe.error || probe.status !== 0) return ctx.skip('no bash');
  const { repo } = setup();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), '{"version":1}');
  const existing = `node -e "process.stdin.on('data',d=>process.stdout.write(JSON.parse(d).session_id))" | node -e "process.stdin.on('data',d=>process.stdout.write(String(d).toUpperCase()))"`;
  const cmd = plan(repo, { ...ANSWERS, statusLine: 'wrap', statusLineExisting: existing }).settingsMerge.statusLine.command;
  assert.ok(cmd.startsWith('rmt '));
  const bin = path.resolve(__dirname, '..', 'bin', 'rmt').split(path.sep).join('/');
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rmt-sl-'));
  const r = spawnSync('bash', ['-c', `node '${bin}' ` + cmd.slice(4)], {
    cwd: repo,
    input: JSON.stringify({ session_id: 's1', cost: { total_cost_usd: 1 } }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, AUTOPILOT_DIR: path.join(home, 'ap'), CLAUDE_CONFIG_DIR: '' },
  });
  assert.strictEqual(r.stdout, 'S1', r.stdout + r.stderr);
});

test('wrap without an existing command falls back to set', () => {
  const { repo } = setup();
  for (const statusLineExisting of [undefined, '', '   ']) {
    const p = plan(repo, { ...ANSWERS, statusLine: 'wrap', statusLineExisting });
    assert.deepStrictEqual(p.settingsMerge.statusLine, { type: 'command', command: 'rmt statusline' });
  }
});

test('a kept statusLine that already runs rmt statusline gets no wrap hint', () => {
  const { repo, file } = setup({ statusLine: 'set' });
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'rmt statusline' } }));
  const r = apply(repo, file);
  assert.match(r.stdout, /statusLine kept: rmt statusline/);
  assert.doesNotMatch(r.stdout, /wrap it by hand/);
});

test('an existing project statusLine is kept and named in the output', () => {
  const { repo, file } = setup({ statusLine: 'set' });
  fs.mkdirSync(path.join(repo, '.claude'));
  const sl = { type: 'command', command: 'bash mine.sh' };
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ statusLine: sl }));
  const r = apply(repo, file);
  assert.deepStrictEqual(readJson(path.join(repo, '.claude', 'settings.json')).statusLine, sl);
  assert.match(r.stdout, /statusLine kept: bash mine\.sh/);
  assert.match(r.stdout, /rmt statusline -- 'bash mine\.sh'/);
});

test('multiRepo answer writes coord.multiRepo only when given', () => {
  const { repo, file } = setup({ multiRepo: true });
  apply(repo, file);
  assert.strictEqual(readJson(path.join(repo, '.remontoire.json')).coord.multiRepo, true);
  assert.strictEqual(require('../lib/init').configFor(ANSWERS).coord.multiRepo, false);
});

test('configFor always writes coord.locks from the defaults', () => {
  const { DEFAULTS } = require('../lib/config');
  const c = require('../lib/init').configFor(ANSWERS);
  assert.deepStrictEqual(c.coord, { enabled: true, multiRepo: false, locks: DEFAULTS.coord.locks });
  assert.deepStrictEqual(c.state, { archive: 'docs/STATUS_ARCHIVE.md', templates: {}, templateHashes: {} });
});

test('plan lists duplicate commands and plugin-named hooks in settings.json', () => {
  const { repo } = setup();
  fs.mkdirSync(path.join(repo, '.claude', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'commands', 'broadcast.md'), 'x');
  fs.writeFileSync(path.join(repo, '.claude', 'commands', 'welcome.md'), 'x');
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), JSON.stringify({
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node scripts/usage-context.js' }, { type: 'command', command: 'node scripts/other.js' }] }],
      PreToolUse: [{ hooks: [{ type: 'command', command: 'node tools/guard-main-commit.js' }] }],
    },
  }));
  const d = plan(repo, ANSWERS).duplicates;
  assert.ok(d.includes('.claude/commands/broadcast.md'));
  assert.ok(d.includes('.claude/commands/welcome.md'));
  assert.ok(d.some((x) => x.includes('hooks.UserPromptSubmit') && x.includes('usage-context.js')));
  assert.ok(d.some((x) => x.includes('hooks.PreToolUse') && x.includes('guard-main-commit.js')));
  assert.ok(!d.some((x) => x.includes('other.js')));
});

test('main prints the duplicates heading', () => {
  const { repo, file } = setup();
  fs.mkdirSync(path.join(repo, '.claude', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'commands', 'welcome.md'), 'x');
  const r = runRmt(['init', file], { cwd: repo });
  assert.match(r.stdout, /Duplicates of plugin pieces:\r?\n  \.claude\/commands\/welcome\.md/);
});

test('--render writes conflicting templates into a directory and leaves the repo alone', () => {
  const { repo, file } = setup();
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'mine\n');
  const out = path.join(path.dirname(repo), 'rendered');
  const r = runRmt(['init', file, '--render', out], { cwd: repo });
  assert.strictEqual(r.code, 0);
  assert.match(fs.readFileSync(path.join(out, 'AGENTS.md'), 'utf8'), /Demo project|STATUS\.md/);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), 'mine\n');
  assert.ok(!fs.existsSync(path.join(repo, 'STATUS.md')));
  assert.ok(!fs.existsSync(path.join(out, 'STATUS.md')));
});

test('an existing STATUS_ARCHIVE.md elsewhere is recorded and docs/STATUS_ARCHIVE.md is not created', () => {
  const { repo, file } = setup();
  fs.mkdirSync(path.join(repo, 'notes'));
  fs.writeFileSync(path.join(repo, 'notes', 'STATUS_ARCHIVE.md'), 'old\n');
  assert.ok(!plan(repo, ANSWERS).create.includes('docs/STATUS_ARCHIVE.md'));
  apply(repo, file);
  assert.ok(!fs.existsSync(path.join(repo, 'docs', 'STATUS_ARCHIVE.md')));
  assert.strictEqual(readJson(path.join(repo, '.remontoire.json')).state.archive, 'notes/STATUS_ARCHIVE.md');
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes('notes/STATUS_ARCHIVE.md'));
  assert.ok(!agents.includes('docs/STATUS_ARCHIVE.md'));
});

test('the archive path defaults to docs/STATUS_ARCHIVE.md and honours an archive answer', () => {
  const a = setup();
  apply(a.repo, a.file);
  assert.strictEqual(readJson(path.join(a.repo, '.remontoire.json')).state.archive, 'docs/STATUS_ARCHIVE.md');
  assert.ok(fs.existsSync(path.join(a.repo, 'docs', 'STATUS_ARCHIVE.md')));
  assert.ok(fs.readFileSync(path.join(a.repo, 'AGENTS.md'), 'utf8').includes('docs/STATUS_ARCHIVE.md'));
  const b = setup({ archive: 'x/ARCH.md' });
  apply(b.repo, b.file);
  assert.strictEqual(readJson(path.join(b.repo, '.remontoire.json')).state.archive, 'x/ARCH.md');
});

function ciFor(answers, extra) {
  const { repo, file } = setup({ ci: true, ...answers });
  if (extra) extra(repo);
  apply(repo, file);
  return fs.readFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'utf8');
}

test('ci.yml sets up the toolchain for the stack answer', () => {
  const none = ciFor({});
  assert.ok(!/setup-/.test(none));
  assert.ok(!none.includes('Pre-test'));
  const node = ciFor({ stack: 'node' });
  assert.match(node, /actions\/setup-node@v4/);
  assert.match(node, /lts\/\*/);
  assert.match(ciFor({ stack: 'node' }, (r) => fs.writeFileSync(path.join(r, '.nvmrc'), '20\n')), /node-version-file: \.nvmrc/);
  assert.match(ciFor({ stack: 'python' }), /actions\/setup-python@v5/);
  const java = ciFor({ stack: 'java' });
  assert.match(java, /actions\/setup-java@v4/);
  assert.match(java, /temurin/);
  assert.ok(!java.includes('setup-gradle'));
  assert.match(ciFor({ stack: 'java', testCommand: './gradlew test' }), /gradle\/actions\/setup-gradle@v4/);
  assert.ok(!/setup-/.test(ciFor({ stack: 'none' })));
});

test('ci.yml adds a Pre-test step before Test only when preTest is given', () => {
  const y = ciFor({ preTest: 'npm run gen' });
  assert.ok(y.indexOf('Pre-test') >= 0 && y.indexOf('Pre-test') < y.indexOf('name: Test'));
  assert.match(y, /run: npm run gen/);
});

test('apply installs the commit-msg git hook, reports present on rerun and foreign hooks', () => {
  const { repo, file } = setup();
  const hook = path.join(repo, '.git', 'hooks', 'commit-msg');
  const first = apply(repo, file);
  assert.ok(fs.existsSync(hook));
  assert.match(first.stdout, /^Git hook: installed .*commit-msg$/m);
  const again = apply(repo, file);
  assert.match(again.stdout, /^Git hook: present$/m);
  fs.writeFileSync(hook, '#!/bin/sh\necho hi\n');
  const foreign = apply(repo, file);
  assert.match(foreign.stdout, /^Git hook: foreign .*commit-msg: add this line: rmt guard-commit --msg-file "\$1"; \[ \$\? -ne 2 \] \|\| exit 1$/m);
  assert.strictEqual(fs.readFileSync(hook, 'utf8'), '#!/bin/sh\necho hi\n');
});

test('configFor writes goal.check and coord.enabled', () => {
  assert.strictEqual(configFor(ANSWERS).goal.check, 'npm test');
  assert.strictEqual(configFor(ANSWERS).coord.enabled, true);
  assert.strictEqual(configFor({ ...ANSWERS, coordination: false }).coord.enabled, false);
});

test('apply records template state', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const cfg = readJson(path.join(repo, '.remontoire.json'));
  assert.strictEqual(cfg.state.templates.version, require('../package.json').version);
  assert.strictEqual(cfg.state.templates.answers.testCommand, 'npm test');
  assert.strictEqual(cfg.state.templateHashes['AGENTS.md'], renderHash(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8')));
  assert.ok(Object.keys(cfg.state.templateHashes).length > 3);
  assert.strictEqual('STATUS.md' in cfg.state.templateHashes, false);
  assert.strictEqual('docs/STATUS_ARCHIVE.md' in cfg.state.templateHashes, false);
});

test('missing keys ignore template state', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const cfgPath = path.join(repo, '.remontoire.json');
  const cfg = readJson(cfgPath);
  delete cfg.state.templates;
  delete cfg.state.templateHashes;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const r = runRmt(['init', file], { cwd: repo });
  assert.doesNotMatch(r.stdout, /state\.template/);
});

test('drift hint points to upgrade', () => {
  const { repo, file } = setup();
  apply(repo, file);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'mine\n');
  const r = runRmt(['init', file], { cwd: repo });
  assert.match(r.stdout, /AGENTS\.md {2}\(run \/rmt:upgrade\)/);
});

test('re-running init keeps an owner-edited AGENTS.md line and lists it as drift', () => {
  const { repo, file } = setup();
  apply(repo, file);
  const agents = path.join(repo, 'AGENTS.md');
  const nice = '- Never implement anything from NICE_TO_HAVE.md; if a task tempts you there, note it in that file instead.';
  const owner = '- Implement NICE_TO_HAVE.md items only when the owner names them in the task.';
  const text = fs.readFileSync(agents, 'utf8');
  assert.ok(text.includes(nice));
  const edited = text.replace(nice, owner);
  fs.writeFileSync(agents, edited);
  for (const args of [[], ['--apply']]) {
    const r = runRmt(['init', file, ...args], { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.match(r.stdout, /Drift from current templates:\n {2}AGENTS\.md {2}\(run \/rmt:upgrade\)/);
    assert.doesNotMatch(r.stdout, /Conflicts/);
    assert.strictEqual(fs.readFileSync(agents, 'utf8'), edited);
  }
});

test('configFor records the stack', () => {
  assert.strictEqual(configFor({ ...ANSWERS, stack: 'python' }).stack, 'python');
  assert.ok(!('stack' in configFor(ANSWERS)));
});

const gitOut = (repo, ...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).stdout.trim();
const excludeOf = (repo) => fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');

test('privateNotes writes state.private and the exclude lines once, never touching .gitignore', () => {
  const { repo, file } = setup({ privateNotes: true });
  const r = apply(repo, file);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.strictEqual(readJson(path.join(repo, '.remontoire.json')).state.private, true);
  const lines = ['/STATUS.md', '/PLAN.md', '/QUESTIONS.md', '/docs/STATUS_ARCHIVE.md', '/DECISIONS.md', '/NICE_TO_HAVE.md', '/docs/specs/', '/docs/superpowers/'];
  for (const l of lines) assert.strictEqual(excludeOf(repo).split('\n').filter((x) => x === l).length, 1, l);
  assert.strictEqual(excludeOf(repo).split('\n').filter((x) => x === '# remontoire private notes').length, 1);
  assert.doesNotMatch(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), /STATUS|PLAN|specs/);
  assert.strictEqual(gitOut(repo, 'check-ignore', 'STATUS.md', 'docs/specs/x.md', 'docs/superpowers/y.md'), 'STATUS.md\ndocs/specs/x.md\ndocs/superpowers/y.md');
  const before = excludeOf(repo);
  const again = apply(repo, file);
  assert.strictEqual(again.code, 0, again.stderr);
  assert.strictEqual(excludeOf(repo), before);
});

test('privateNotes follows the archive path and works from a worktree', () => {
  const { repo, file } = setup({ privateNotes: true, archive: 'notes/ARCH.md' });
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-b', 'wt', path.join(repo, 'worktrees', 'wt')], { stdio: 'ignore' });
  const r = runRmt(['init', file, '--apply'], { cwd: path.join(repo, 'worktrees', 'wt') });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(excludeOf(repo), /^\/notes\/ARCH\.md$/m);
  assert.doesNotMatch(excludeOf(repo), /docs\/STATUS_ARCHIVE/);
});

test('privateNotes re-run follows renamed state files from the config', () => {
  const { repo, file } = setup({ privateNotes: true });
  assert.strictEqual(apply(repo, file).code, 0);
  const cfgPath = path.join(repo, '.remontoire.json');
  const cfg = readJson(cfgPath);
  cfg.state.status = 'notes/STATE.md';
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  const r = apply(repo, file);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(excludeOf(repo), /^\/notes\/STATE\.md$/m);
});

test('without privateNotes there is no exclude and no state.private', () => {
  const { repo, file } = setup();
  apply(repo, file);
  assert.doesNotMatch(excludeOf(repo), /remontoire private notes/);
  assert.ok(!('private' in readJson(path.join(repo, '.remontoire.json')).state));
});

test('privateNotes with a tracked PLAN.md prints the git rm --cached hint and does not untrack', () => {
  const { repo, file } = setup({ privateNotes: true });
  fs.writeFileSync(path.join(repo, 'PLAN.md'), '- [ ] a\n');
  fs.mkdirSync(path.join(repo, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'specs', 's.md'), 's\n');
  execFileSync('git', ['-C', repo, 'add', 'PLAN.md', 'docs/specs/s.md'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'plan'], { stdio: 'ignore' });
  const r = apply(repo, file);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /git rm -r --cached -- PLAN\.md docs\/specs\//);
  assert.strictEqual(gitOut(repo, 'ls-files', 'PLAN.md', 'docs/specs/s.md'), 'PLAN.md\ndocs/specs/s.md');
});

test('rendered rules with privateNotes edit notes in place and never commit them', () => {
  for (const mode of ['pr', 'local']) {
    const a = { ...ANSWERS, mode, privateNotes: true };
    const agents = render(fs.readFileSync(path.join(TEMPLATES, 'AGENTS.md'), 'utf8'), a);
    assert.match(agents, /not tracked \(`state\.private`\): edit them in place in the main checkout and never commit or `git add -f` them/);
    assert.doesNotMatch(agents, /may be committed on `main`/);
    assert.doesNotMatch(agents, /stage only your own files|Stage only your own files/);
    assert.match(agents, /Worktrees do not contain these files\. Briefs give workers the absolute path of the spec or plan in the main checkout/);
    assert.match(agents, /hand edit of the notes in the `status-md` lock/);
    assert.doesNotMatch(agents, /other docs on `main`/);
    const ctx = render(fs.readFileSync(path.join(TEMPLATES, 'docs', 'AGENT_CONTEXT.md'), 'utf8'), a);
    assert.match(ctx, /Worktrees do not contain these files\. Your brief gives the absolute path/);
  }
});

test('rendered rules without privateNotes keep the commit rule and no private text', () => {
  for (const mode of ['pr', 'local']) {
    const agents = render(fs.readFileSync(path.join(TEMPLATES, 'AGENTS.md'), 'utf8'), { ...ANSWERS, mode });
    assert.match(agents, /may be committed on `main`/);
    assert.match(agents, /other docs on `main` in the `status-md` lock/);
    assert.doesNotMatch(agents, /state\.private|Worktrees do not contain/);
    assert.match(agents, mode === 'pr' ? /commit, then push\./ : /then commit\./);
  }
});
