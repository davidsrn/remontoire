const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tmpRepo, runRmt } = require('./helpers');
const { historyFor } = require('../lib/history');
const { render, renderContext, renderHash } = require('../lib/init');
const { version } = require('../package.json');

const ANSWERS = { project: 'Demo project', testCommand: 'npm test', mode: 'pr', base: 'main', merge: 'human', coordination: true, plannerModel: 'opus', workerModel: 'sonnet', ci: true, docsOnProtected: false };
const BRANCH = 'chore/rmt-upgrade-' + version;
const WT = 'worktrees/chore-rmt-upgrade-' + version;

function g(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function oldRepo(git = {}) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, goal: { check: 'npm test' }, coord: { enabled: true }, git }));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), render(historyFor('AGENTS.md')[0].content, renderContext(repo, ANSWERS)));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-m', 'old render');
  return repo;
}

function withOrigin(repo) {
  const bare = path.join(path.dirname(repo), 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'ignore' });
  g(repo, 'remote', 'add', 'origin', bare);
  g(repo, 'push', '-u', 'origin', 'main');
}

test('refuses uninitialised repo', () => {
  const r = runRmt(['upgrade'], { cwd: tmpRepo() });
  assert.strictEqual(r.code, 3);
  assert.match(r.stderr, /\/workflow-init/);
});

test('dry run writes nothing', () => {
  const repo = oldRepo();
  const r = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /AGENTS\.md/);
  assert.strictEqual(g(repo, 'status', '--porcelain'), '');
  assert.strictEqual(g(repo, 'branch', '--list', BRANCH), '');
});

test('ambiguous stops', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1 }));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# AGENTS.md\n\nDemo\n\nThe gate for code changes is: `make test`\n\nrmt start --check "npm test"\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-m', 'init');
  for (const args of [['upgrade'], ['upgrade', '--apply']]) {
    const r = runRmt(args, { cwd: repo });
    assert.strictEqual(r.code, 2, r.stderr);
    assert.match(r.stdout, /^Ambiguous: testCommand: /m);
    assert.strictEqual(g(repo, 'branch', '--list', BRANCH), '');
  }
});

test('apply clean', () => {
  const repo = oldRepo();
  const tip = g(repo, 'rev-parse', 'main');
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp('Worktree: ' + WT + ' \\(branch ' + BRANCH + '\\)'));
  assert.match(r.stdout, /Next: rmt land/);
  const wt = path.join(repo, WT);
  assert.ok(fs.existsSync(wt));
  assert.strictEqual(g(repo, 'rev-parse', 'main'), tip);
  assert.strictEqual(g(wt, 'log', '--format=%s', 'main..HEAD'), 'chore: upgrade remontoire templates to ' + version);
  assert.strictEqual(g(wt, 'status', '--porcelain'), '');
  const files = g(wt, 'show', '--name-only', '--format=', 'HEAD').split('\n');
  assert.ok(files.includes('AGENTS.md') && files.includes('.remontoire.json'));
  const cfg = JSON.parse(fs.readFileSync(path.join(wt, '.remontoire.json'), 'utf8'));
  assert.strictEqual(cfg.state.templates.version, version);
  assert.strictEqual(cfg.goal.check, 'npm test');
  assert.strictEqual(cfg.coord.enabled, true);
  assert.strictEqual(cfg.state.templateHashes['AGENTS.md'], renderHash(render(fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8'), renderContext(wt, cfg.state.templates.answers))));
  assert.match(fs.readFileSync(path.join(wt, 'AGENTS.md'), 'utf8'), /Demo project/);
});

test('apply with conflict', () => {
  const repo = oldRepo();
  const old = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').split('\n');
  const now = render(fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8'), renderContext(repo, ANSWERS)).split('\n');
  const i = old.findIndex((l, k) => l !== now[k]);
  old[i] = 'PROJECT EDIT';
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), old.join('\n'));
  g(repo, 'commit', '-am', 'edit');
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 1, r.stderr + r.stdout);
  assert.match(r.stdout, /Conflicts:\n {2}AGENTS\.md/);
  const wt = path.join(repo, WT);
  assert.match(fs.readFileSync(path.join(wt, 'AGENTS.md'), 'utf8'), /<<<<<<</);
  assert.match(g(wt, 'status', '--porcelain'), /M AGENTS\.md$/m);
  const files = g(wt, 'show', '--name-only', '--format=', 'HEAD').split('\n');
  assert.ok(files.includes('.remontoire.json') && !files.includes('AGENTS.md'));
  const cfg = JSON.parse(fs.readFileSync(path.join(wt, '.remontoire.json'), 'utf8'));
  assert.strictEqual(cfg.state.templateHashes['AGENTS.md'], renderHash(render(fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8'), renderContext(wt, cfg.state.templates.answers))));
});

test('branch exists', () => {
  const repo = oldRepo();
  assert.strictEqual(runRmt(['upgrade', '--apply'], { cwd: repo }).code, 0);
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 3);
  assert.match(r.stderr, /git worktree remove/);
  assert.match(r.stderr, /git branch -D/);
  assert.match(r.stderr, new RegExp('resume in ' + WT));
  assert.doesNotMatch(r.stderr, /&&/);
});

function ambiguousRepo() {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1 }));
  const old = render(historyFor('AGENTS.md')[0].content, renderContext(repo, { ...ANSWERS, testCommand: 'make test', coordination: false, ci: false }));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), old.split('\n').flatMap((l, i) => (i === 5 ? [l, 'rmt start x --check "npm test"'] : [l])).join('\n'));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-m', 'init');
  return repo;
}

test('ambiguity resolved with --test-command', () => {
  const repo = ambiguousRepo();
  const stopped = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(stopped.code, 2);
  assert.match(stopped.stdout, /--test-command <cmd>/);
  const dry = runRmt(['upgrade', '--test-command', 'make test'], { cwd: repo });
  assert.strictEqual(dry.code, 0, dry.stderr + dry.stdout);
  assert.doesNotMatch(dry.stdout, /^Ambiguous/m);
  assert.strictEqual(g(repo, 'status', '--porcelain'), '');
  const r = runRmt(['upgrade', '--apply', '--test-command', 'make test'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  const cfg = JSON.parse(fs.readFileSync(path.join(repo, WT, '.remontoire.json'), 'utf8'));
  assert.strictEqual(cfg.goal.check, 'make test');
  assert.strictEqual(g(repo, 'status', '--porcelain', '--untracked-files=no'), '');
});

test('missing hook alone is installed, not an upgrade', () => {
  const repo = oldRepo();
  assert.strictEqual(runRmt(['upgrade', '--apply'], { cwd: repo }).code, 0);
  g(repo, 'merge', '--no-ff', '-m', 'land', BRANCH);
  g(repo, 'worktree', 'remove', '--force', path.join(repo, WT));
  g(repo, 'branch', '-D', BRANCH);
  const hook = path.join(repo, '.git', 'hooks', 'commit-msg');
  fs.rmSync(hook, { force: true });
  const dry = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(dry.code, 0, dry.stderr + dry.stdout);
  assert.match(dry.stdout, /installs commit-msg guard/);
  assert.match(dry.stdout, /Nothing to upgrade\./);
  assert.ok(!fs.existsSync(hook));
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Git hook: installed/);
  assert.match(r.stdout, /Nothing to upgrade\./);
  assert.ok(fs.existsSync(hook));
  assert.strictEqual(g(repo, 'branch', '--list', 'chore/rmt-upgrade-*'), '');
  assert.strictEqual(g(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
});

test('refuses when templates are from a newer plugin', () => {
  const repo = oldRepo();
  const file = path.join(repo, '.remontoire.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.state = { templates: { version: '99.0.0', answers: {} } };
  fs.writeFileSync(file, JSON.stringify(cfg));
  g(repo, 'commit', '-am', 'newer');
  for (const args of [['upgrade'], ['upgrade', '--apply']]) {
    const r = runRmt(args, { cwd: repo });
    assert.strictEqual(r.code, 3);
    assert.match(r.stderr, /newer than this plugin/);
    assert.strictEqual(g(repo, 'branch', '--list', BRANCH), '');
  }
});

test('second upgrade after landing', () => {
  const repo = oldRepo();
  assert.strictEqual(runRmt(['upgrade', '--apply'], { cwd: repo }).code, 0);
  g(repo, 'merge', '--no-ff', '-m', 'land', BRANCH);
  g(repo, 'worktree', 'remove', '--force', path.join(repo, WT));
  g(repo, 'branch', '-D', BRANCH);
  for (const args of [['upgrade'], ['upgrade', '--apply']]) {
    const r = runRmt(args, { cwd: repo });
    assert.strictEqual(r.code, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /Nothing to upgrade\./);
  }
  assert.strictEqual(g(repo, 'branch', '--list', BRANCH), '');
});

test('cli help lists upgrade', () => {
  assert.match(runRmt(['help']).stdout, /upgrade/);
  assert.match(runRmt(['upgrade', '--help']).stdout, /Usage: rmt upgrade \[--apply\]/);
});

test('rmt land works from the upgrade worktree', () => {
  const prRepo = oldRepo();
  withOrigin(prRepo);
  assert.strictEqual(runRmt(['upgrade', '--apply'], { cwd: prRepo }).code, 0);
  const log = path.join(path.dirname(prRepo), 'gh.log');
  const script = path.join(path.dirname(prRepo), 'fakegh.js');
  fs.writeFileSync(script, "const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(process.env.FAKE_GH_LOG,a.join(' ')+'\\n');if(a[0]==='pr'&&a[1]==='view')process.exit(1);\n");
  const pr = runRmt(['land'], { cwd: path.join(prRepo, WT), env: { RMT_GH: script, FAKE_GH_LOG: log } });
  assert.strictEqual(pr.code, 0, pr.stderr + pr.stdout);
  assert.ok(fs.readFileSync(log, 'utf8').includes('pr create --base main --fill'));

  const localRepo = oldRepo({ mode: 'local' });
  withOrigin(localRepo);
  assert.strictEqual(runRmt(['upgrade', '--apply'], { cwd: localRepo }).code, 0);
  const local = runRmt(['land', '--run'], { cwd: path.join(localRepo, WT) });
  assert.strictEqual(local.code, 0, local.stderr + local.stdout);
  assert.ok(g(localRepo, 'log', 'main', '--format=%s').includes('chore: upgrade remontoire templates to ' + version));
});

test('warns when origin is ahead of local base', () => {
  const repo = oldRepo();
  withOrigin(repo);
  const other = path.join(path.dirname(repo), 'other');
  execFileSync('git', ['clone', path.join(path.dirname(repo), 'origin.git'), other], { stdio: 'ignore' });
  g(other, 'config', 'user.email', 't@example.com');
  g(other, 'config', 'user.name', 'T');
  g(other, 'commit', '--allow-empty', '-m', 'remote work');
  g(other, 'push', 'origin', 'main');
  g(repo, 'fetch', 'origin');
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stderr, /origin\/main is ahead of local main by 1 commit\(s\); run git fetch && git merge --ff-only origin\/main on main first/);
});

test('plans from the base tip, not the main checkout', () => {
  const repo = oldRepo();
  g(repo, 'checkout', '-b', 'other');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'unrelated\n');
  g(repo, 'commit', '-am', 'other work');
  const r = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /AGENTS\.md/);
  assert.doesNotMatch(r.stdout, /Nothing to upgrade/);
  assert.strictEqual(g(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
});

test('inferred goal.check and coord.enabled persist', () => {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1 }));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), render(historyFor('AGENTS.md')[0].content, renderContext(repo, { ...ANSWERS, coordination: false, ci: false })));
  g(repo, 'add', '-A');
  g(repo, 'commit', '-m', 'old render');
  const first = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(first.code, 0, first.stderr + first.stdout);
  assert.match(first.stdout, /Inferred: /);
  g(repo, 'merge', '--no-ff', '-m', 'land', BRANCH);
  g(repo, 'worktree', 'remove', '--force', path.join(repo, WT));
  g(repo, 'branch', '-D', BRANCH);
  const second = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(second.code, 0, second.stderr + second.stdout);
  assert.match(second.stdout, /Nothing to upgrade\./);
});

const NICE_LINE = '- Never implement anything from NICE_TO_HAVE.md; if a task tempts you there, note it in that file instead.';
const OWNER_LINE = '- Implement NICE_TO_HAVE.md items only when the owner names them in the task.';

function ownerEditedRepo() {
  const repo = oldRepo();
  const file = path.join(repo, 'AGENTS.md');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(NICE_LINE));
  fs.writeFileSync(file, text.replace(NICE_LINE, OWNER_LINE));
  g(repo, 'commit', '-am', 'owner policy');
  return repo;
}

test('dry run keeps an owner-edited AGENTS.md line and reports it as merged or conflict', () => {
  const repo = ownerEditedRepo();
  const before = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  const r = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /^(merged|conflict) {2}AGENTS\.md/m);
  assert.doesNotMatch(r.stdout, /^update {2}AGENTS\.md/m);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), before);
  assert.strictEqual(g(repo, 'status', '--porcelain'), '');
});

test('apply keeps an owner-edited AGENTS.md line instead of overwriting it', () => {
  const repo = ownerEditedRepo();
  const tip = g(repo, 'rev-parse', 'main');
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.ok(r.code === 0 || r.code === 1, r.stderr + r.stdout);
  assert.match(r.stdout, /^(merged|conflict) {2}AGENTS\.md/m);
  assert.strictEqual(g(repo, 'rev-parse', 'main'), tip);
  assert.ok(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').includes(OWNER_LINE));
  const upgraded = fs.readFileSync(path.join(repo, WT, 'AGENTS.md'), 'utf8');
  assert.ok(upgraded.includes(OWNER_LINE));
  const tpl = render(fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8'), renderContext(repo, ANSWERS));
  assert.notStrictEqual(upgraded, tpl);
  if (r.code === 1) assert.match(r.stdout, /Conflicts:\n {2}AGENTS\.md/);
});

function localRepo() {
  const repo = tmpRepo();
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '.remontoire.json\nAGENTS.md\n.claude/\n');
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, goal: { check: 'npm test' }, coord: { enabled: true }, git: {} }));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), render(historyFor('AGENTS.md')[0].content, renderContext(repo, ANSWERS)));
  return repo;
}

test('local-only dry run reports in place and writes nothing', () => {
  const repo = localRepo();
  const before = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  const r = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^Local-only workflow: upgrading in place \(nothing is committed\)\./m);
  assert.match(r.stdout, /AGENTS\.md/);
  assert.strictEqual(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), before);
  assert.strictEqual(g(repo, 'status', '--porcelain'), '');
  assert.strictEqual(g(repo, 'branch', '--list', 'chore/rmt-upgrade-*'), '');
});

test('local-only apply writes in place without committing', () => {
  const repo = localRepo();
  const count = g(repo, 'log', '--oneline').split('\n').length;
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Upgraded in place; nothing was committed\./);
  assert.strictEqual(g(repo, 'log', '--oneline').split('\n').length, count);
  const cfg = JSON.parse(fs.readFileSync(path.join(repo, '.remontoire.json'), 'utf8'));
  assert.strictEqual(cfg.state.templates.version, version);
  assert.ok(cfg.state.templateHashes['AGENTS.md']);
  assert.strictEqual(g(repo, 'branch', '--list', 'chore/rmt-upgrade-*'), '');
  assert.ok(!fs.existsSync(path.join(repo, 'worktrees')));
  assert.ok(!fs.existsSync(path.join(repo, '.gitignore')));
  const exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\.remontoire\.local\.json$/m);
});

test('local-only second run is a no-op', () => {
  const repo = localRepo();
  assert.strictEqual(runRmt(['upgrade', '--apply'], { cwd: repo }).code, 0);
  const r = runRmt(['upgrade'], { cwd: repo });
  assert.strictEqual(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Nothing to upgrade\./);
});

test('local-only refuses tracked template files', () => {
  const repo = localRepo();
  g(repo, 'add', '-f', 'AGENTS.md');
  g(repo, 'commit', '-m', 'track agents');
  const before = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  for (const args of [['upgrade'], ['upgrade', '--apply']]) {
    const r = runRmt(args, { cwd: repo });
    assert.strictEqual(r.code, 3, r.stderr + r.stdout);
    assert.match(r.stderr, /local-only workflow, but these files are tracked: .*AGENTS\.md/);
  }
  assert.strictEqual(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), before);
});

test('local-only apply leaves conflicts in place', () => {
  const repo = localRepo();
  const count = g(repo, 'log', '--oneline').split('\n').length;
  const old = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8').split('\n');
  const now = render(fs.readFileSync(path.join(__dirname, '..', 'skills', 'workflow-init', 'templates', 'AGENTS.md'), 'utf8'), renderContext(repo, ANSWERS)).split('\n');
  const i = old.findIndex((l, k) => l !== now[k]);
  old[i] = 'PROJECT EDIT';
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), old.join('\n'));
  const r = runRmt(['upgrade', '--apply'], { cwd: repo });
  assert.strictEqual(r.code, 1, r.stderr + r.stdout);
  assert.match(r.stdout, /Next: resolve the conflict markers in .*AGENTS\.md/);
  assert.match(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), /<<<<<<</);
  assert.strictEqual(g(repo, 'log', '--oneline').split('\n').length, count);
});
