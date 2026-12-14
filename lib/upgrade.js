const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { historyFor } = require('./history');
const { render, renderContext, templateFiles, renderHash, DATA_FILES, plan, configFor, applyExtras, privateExcludeFile, TEMPLATES } = require('./init');
const { rebuildAnswers } = require('./upgrade-answers');
const { DEFAULTS, loadConfig, compareVersions } = require('./config');
const { installGitHook, hookStale } = require('./githook');
const { commonDir, winPath } = require('./git');

const lf = (t) => t.replace(/\r\n/g, '\n');

function lines(text) {
  const l = lf(text).split('\n');
  if (l[l.length - 1] === '') l.pop();
  return l;
}

function diffLineCount(a, b) {
  const x = lines(a);
  const y = lines(b);
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
    endX--;
    endY--;
  }
  const xs = x.slice(start, endX);
  const ys = y.slice(start, endY);
  let prev = new Array(ys.length + 1).fill(0);
  for (let i = 1; i <= xs.length; i++) {
    const cur = [0];
    for (let j = 1; j <= ys.length; j++) cur[j] = xs[i - 1] === ys[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return xs.length + ys.length - 2 * prev[ys.length];
}

function pickBase(root, relPath, current, answers, storedHash) {
  const ctx = renderContext(root, answers);
  let best = null;
  for (const entry of historyFor(relPath)) {
    const content = render(entry.content, ctx);
    if (storedHash && renderHash(content) === storedHash) return { content, match: 'exact', commit: entry.commit, diffLines: diffLineCount(current, content) };
    const diffLines = diffLineCount(current, content);
    if (!best || diffLines <= best.diffLines) best = { content, match: 'closest', commit: entry.commit, diffLines };
  }
  if (!best) return { content: '', match: 'closest', commit: '', diffLines: lines(current).length };
  if (best.diffLines === 0) best.match = 'exact';
  return best;
}

function mergeFile(current, base, next) {
  const crlf = current.includes('\r\n');
  const c = lf(current);
  const b = lf(base);
  const n = lf(next);
  const back = (t) => (crlf ? t.replace(/\n/g, '\r\n') : t);
  if (c === n) return { text: current, state: 'unchanged' };
  if (c === b) return { text: back(n), state: 'update' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-merge-'));
  try {
    const files = [c, b, n].map((t, i) => {
      const f = path.join(dir, String(i));
      fs.writeFileSync(f, t);
      return f;
    });
    const r = spawnSync('git', ['merge-file', '-p', '-L', 'current', '-L', 'base', '-L', 'remontoire', ...files], { encoding: 'utf8' });
    if (r.error) throw r.error;
    if (r.status === null || r.status > 127) throw new Error('git merge-file failed: ' + (r.stderr || '').trim());
    const text = r.stdout;
    if (r.status > 0) return { text: back(text), state: 'conflict' };
    if (text === c) return { text: current, state: 'unchanged' };
    return { text: back(text), state: 'merged' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function planUpgrade(root, opts = {}) {
  const configPath = ['.remontoire.json', '.claude/remontoire.json'].find((f) => fs.existsSync(path.join(root, f)));
  if (!configPath) throw new Error('not initialised: run /workflow-init first');
  const rawConfig = JSON.parse(fs.readFileSync(path.join(root, configPath), 'utf8'));
  const { base, next, inferred, ambiguous } = rebuildAnswers(root, rawConfig, opts);
  if (rawConfig.state && typeof rawConfig.state.private === 'boolean') next.privateNotes = rawConfig.state.private;
  const initPlan = plan(root, next);
  const answers = { base, next };
  const version = rawConfig && rawConfig.state && rawConfig.state.templates ? rawConfig.state.templates.version : null;
  const result = { version, answers, inferred, ambiguous, files: [], initPlan, testCommand: opts.testCommand || '' };
  if (ambiguous.length) return result;

  const archive = initPlan.archive || DEFAULTS.state.archive;
  const nextAnswers = { ...next, archive };
  const baseAnswers = { ...base, archive: base.archive || archive };
  const data = DATA_FILES.concat(archive);
  const ctx = renderContext(root, nextAnswers);
  const hashes = (rawConfig && rawConfig.state && rawConfig.state.templateHashes) || {};
  const shipped = templateFiles(nextAnswers);

  for (const f of shipped) {
    const dest = path.join(root, f);
    const text = render(fs.readFileSync(path.join(TEMPLATES, f), 'utf8'), ctx);
    const isData = data.includes(f);
    if (!fs.existsSync(dest)) {
      result.files.push(isData ? { path: f, state: 'create', text } : { path: f, state: 'create', text, hash: renderHash(text) });
      continue;
    }
    if (isData) continue;
    const current = fs.readFileSync(dest, 'utf8');
    const hash = renderHash(text);
    if (lf(current) === lf(text)) {
      result.files.push({ path: f, state: 'unchanged', text: current, hash });
      continue;
    }
    const picked = pickBase(root, f, current, baseAnswers, hashes[f]);
    const merged = mergeFile(current, picked.content, text);
    result.files.push({ path: f, state: merged.state, match: picked.match, commit: picked.commit, diffLines: picked.diffLines, text: merged.text, hash });
  }

  for (const f of Object.keys(hashes)) {
    if (!data.includes(f) && !fs.existsSync(path.join(TEMPLATES, f)) && fs.existsSync(path.join(root, f))) result.files.push({ path: f, state: 'removed' });
  }
  return result;
}

const USAGE = 'Usage: rmt upgrade [--apply] [--test-command <cmd>]';
const WRITES = ['update', 'merged', 'conflict', 'create'];

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function needsUpgrade(p, version) {
  const ip = p.initPlan;
  return (
    p.files.some((f) => f.state !== 'unchanged' && f.state !== 'removed') ||
    ip.settingsChanged ||
    ip.ignoreMissing.length > 0 ||
    ip.missingKeys.length > 0 ||
    p.inferred.length > 0 ||
    p.version !== version
  );
}

function report(p, local) {
  for (const a of p.ambiguous) console.log(('Ambiguous: ' + a.key + ': ' + a.candidates.join(' | ')).trimEnd());
  if (p.ambiguous.length) console.log('Rerun with --test-command <cmd> to choose the test command.');
  for (const i of p.inferred) console.log('Inferred: ' + i.key + ' = ' + JSON.stringify(i.value) + ' (' + i.source + ')');
  for (const f of p.files) {
    if (f.state === 'unchanged') continue;
    let detail = '';
    if (f.state === 'removed') detail = 'no longer shipped, left in place';
    else if (f.state !== 'create') detail = f.match + ' match' + (f.commit ? ' ' + f.commit.slice(0, 7) : '') + ', ' + f.diffLines + ' lines differ';
    console.log(f.state + '  ' + f.path + (detail ? '  (' + detail + ')' : ''));
  }
  const ip = p.initPlan;
  if (ip.settingsChanged) console.log('settings  .claude/settings.json  (' + ip.settingsParts.join(' and ') + ')');
  if (ip.ignoreMissing.length) console.log((local ? 'exclude  .git/info/exclude  (' : 'gitignore  .gitignore  (') + ip.ignoreMissing.join(', ') + ')');
  if (ip.missingKeys.length) console.log('config  ' + ip.configPath + '  (adds ' + ip.missingKeys.join(', ') + ')');
  if (ip.gitHook.state === 'missing') console.log('hook  ' + ip.gitHook.path + '  (installs commit-msg guard)');
  else if (ip.gitHook.state === 'foreign') console.log('hook  ' + ip.gitHook.path + '  (foreign, left alone)');
  else if (hookStale(ip.gitHook.path)) console.log('hook  ' + ip.gitHook.path + '  (updates commit-msg guard)');
}

function fill(target, src) {
  for (const k of Object.keys(src)) {
    if (target[k] === undefined) target[k] = JSON.parse(JSON.stringify(src[k]));
    else if (isObj(target[k]) && isObj(src[k])) fill(target[k], src[k]);
  }
}

function writeConfig(root, p, version) {
  const file = path.join(root, p.initPlan.configPath);
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const next = p.answers.next;
  fill(cfg, configFor(next));
  if (!isObj(cfg.goal)) cfg.goal = {};
  if (p.testCommand) cfg.goal.check = p.testCommand;
  else if (cfg.goal.check === '' && next.testCommand) cfg.goal.check = next.testCommand;
  if (!isObj(cfg.state)) cfg.state = {};
  cfg.state.templates = { version, answers: next };
  const hashes = isObj(cfg.state.templateHashes) ? cfg.state.templateHashes : {};
  for (const f of p.files) if (f.hash) hashes[f.path] = f.hash;
  cfg.state.templateHashes = hashes;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
}

function refExists(repoRoot, fullRef) {
  return spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', fullRef], { stdio: 'ignore' }).status === 0;
}

function firstError(text) {
  const all = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const real = all.filter((l) => !l.startsWith('warning:'));
  return (real.length ? real[0] : all.join(' ')) || 'unknown error';
}

function planAtBase(mainRoot, base, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-upgrade-'));
  const wt = path.join(dir, 'base');
  try {
    const r = spawnSync('git', ['-C', mainRoot, 'worktree', 'add', '--detach', wt, base], { encoding: 'utf8' });
    if (r.error || r.status !== 0) throw new Error('git worktree add failed: ' + (r.error ? r.error.message : firstError(r.stderr)));
    return planUpgrade(wt, opts);
  } finally {
    spawnSync('git', ['-C', mainRoot, 'worktree', 'remove', '--force', wt], { stdio: 'ignore' });
    spawnSync('git', ['-C', mainRoot, 'worktree', 'prune'], { stdio: 'ignore' });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function isLocalOnly(mainRoot, base) {
  const configPath = ['.remontoire.json', '.claude/remontoire.json'].find((f) => fs.existsSync(path.join(mainRoot, f)));
  if (!configPath) return null;
  return spawnSync('git', ['-C', mainRoot, 'cat-file', '-e', base + ':' + configPath], { stdio: 'ignore' }).status === 0 ? null : configPath;
}

function trackedTargets(mainRoot, p) {
  const targets = p.files.filter((f) => WRITES.includes(f.state)).map((f) => f.path);
  if (p.initPlan.settingsChanged) targets.push('.claude/settings.json');
  targets.push(p.initPlan.configPath);
  return targets.filter((t) => spawnSync('git', ['-C', mainRoot, 'ls-files', '--', t], { encoding: 'utf8' }).stdout.trim() !== '');
}

function main(argv) {
  let apply = false;
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') apply = true;
    else if (argv[i] === '--test-command' && argv[i + 1] !== undefined && argv[i + 1] !== '') opts.testCommand = argv[++i];
    else {
      console.error('rmt upgrade: unexpected argument: ' + argv[i]);
      console.error(USAGE);
      return 3;
    }
  }
  const cwd = winPath(process.cwd());
  const loaded = loadConfig(cwd);
  if (!loaded.root) {
    console.error('rmt upgrade: not inside a git repository');
    return 3;
  }
  const { config } = loaded;
  const mainRoot = path.dirname(commonDir(cwd));
  const version = require('../package.json').version;
  const base = config.git.base;
  if (!refExists(mainRoot, 'refs/heads/' + base)) {
    console.error('rmt upgrade: base branch ' + base + ' does not exist');
    return 3;
  }
  const local = isLocalOnly(mainRoot, base);
  let p;
  try {
    if (local) {
      p = planUpgrade(mainRoot, opts);
      const excl = privateExcludeFile(mainRoot);
      const have = (fs.existsSync(excl) ? fs.readFileSync(excl, 'utf8') : '').split(/\r?\n/).map((l) => l.trim());
      p.initPlan.ignoreMissing = p.initPlan.ignoreMissing.filter((l) => !have.includes(l));
    } else {
      p = planAtBase(mainRoot, base, opts);
    }
  } catch (e) {
    console.error('rmt upgrade: ' + e.message);
    return 3;
  }
  if (p.version && compareVersions(p.version, version) > 0) {
    console.error('rmt upgrade: templates are from ' + p.version + ', newer than this plugin (' + version + '); update the plugin');
    return 3;
  }
  if (p.ambiguous.length) {
    report(p);
    return 2;
  }
  const noop = () => {
    if (p.initPlan.gitHook.state === 'missing') {
      if (apply) {
        const h = installGitHook(mainRoot);
        console.log('Git hook: installed ' + h.path);
      } else {
        console.log('hook  ' + p.initPlan.gitHook.path + '  (installs commit-msg guard)');
      }
    } else if (p.initPlan.gitHook.state === 'ours' && hookStale(p.initPlan.gitHook.path)) {
      if (apply) {
        const h = installGitHook(mainRoot);
        console.log('Git hook: updated ' + h.path);
      } else {
        console.log('hook  ' + p.initPlan.gitHook.path + '  (updates commit-msg guard)');
      }
    }
    console.log('Nothing to upgrade.');
    return 0;
  };
  if (local) {
    const tracked = trackedTargets(mainRoot, p);
    if (tracked.length) {
      console.error('rmt upgrade: local-only workflow, but these files are tracked: ' + tracked.join(', '));
      console.error('Untrack them (git rm --cached) or track the config in ' + base + '.');
      return 3;
    }
  }
  if (!needsUpgrade(p, version)) return noop();
  if (local) {
    console.log('Local-only workflow: upgrading in place (nothing is committed).');
    report(p, true);
    if (!apply) return 0;
    for (const f of p.files) {
      if (!WRITES.includes(f.state)) continue;
      const dest = path.join(mainRoot, f.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.text);
    }
    applyExtras(mainRoot, p.initPlan, p.answers.next, { ignoreToExclude: true });
    writeConfig(mainRoot, p, version);
    const left = p.files.filter((f) => f.state === 'conflict');
    if (left.length) {
      console.log('Next: resolve the conflict markers in ' + left.map((f) => f.path).join(', '));
      return 1;
    }
    console.log('Upgraded in place; nothing was committed.');
    return 0;
  }
  if (!apply) {
    report(p);
    return 0;
  }

  const br = 'chore/rmt-upgrade-' + version;
  const dirName = 'chore-rmt-upgrade-' + version;
  const wtPath = path.join(mainRoot, config.git.worktreeDir, dirName);
  const relWtPath = config.git.worktreeDir.replace(/\\/g, '/') + '/' + dirName;
  const discard = 'git worktree remove ' + relWtPath + '\ngit branch -D ' + br;
  if (refExists(mainRoot, 'refs/heads/' + br) || fs.existsSync(wtPath)) {
    console.error('rmt upgrade: ' + br + ' already exists. Land it (resume in ' + relWtPath + '), or discard it first:\n' + discard);
    return 3;
  }
  if (refExists(mainRoot, 'refs/remotes/origin/' + base)) {
    const ahead = spawnSync('git', ['-C', mainRoot, 'rev-list', '--count', base + '..origin/' + base], { encoding: 'utf8' });
    const n = Number(ahead.stdout);
    if (ahead.status === 0 && n > 0) console.error('Warning: origin/' + base + ' is ahead of local ' + base + ' by ' + n + ' commit(s); run git fetch && git merge --ff-only origin/' + base + ' on ' + base + ' first. The upgrade branches from local ' + base + '.');
  }
  fs.mkdirSync(path.dirname(wtPath), { recursive: true });
  const wt = spawnSync('git', ['-C', mainRoot, 'worktree', 'add', wtPath, '-b', br, base], { encoding: 'utf8' });
  if (wt.error || wt.status !== 0) {
    console.error('rmt upgrade: git worktree add failed: ' + (wt.error ? wt.error.message : firstError(wt.stderr)));
    return 3;
  }

  const discardNow = () => {
    spawnSync('git', ['-C', mainRoot, 'worktree', 'remove', '--force', wtPath], { stdio: 'ignore' });
    spawnSync('git', ['-C', mainRoot, 'worktree', 'prune'], { stdio: 'ignore' });
    spawnSync('git', ['-C', mainRoot, 'branch', '-D', br], { stdio: 'ignore' });
  };
  let conflicts;
  try {
    p = planUpgrade(wtPath, opts);
    if (p.ambiguous.length || !needsUpgrade(p, version)) {
      discardNow();
      if (p.ambiguous.length) {
        report(p);
        return 2;
      }
      return noop();
    }
    report(p);
    const paths = [];
    for (const f of p.files) {
      if (!WRITES.includes(f.state)) continue;
      const dest = path.join(wtPath, f.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.text);
      if (f.state !== 'conflict') paths.push(f.path);
    }
    applyExtras(wtPath, p.initPlan, p.answers.next);
    if (p.initPlan.settingsChanged) paths.push('.claude/settings.json');
    if (p.initPlan.ignoreMissing.length) paths.push('.gitignore');
    writeConfig(wtPath, p, version);
    paths.push(p.initPlan.configPath);
    const run = (args) => spawnSync('git', ['-C', wtPath, ...args], { encoding: 'utf8' });
    const added = run(['add', '--', ...paths]);
    if (added.status === 0 && run(['diff', '--cached', '--quiet']).status === 0) {
      discardNow();
      return noop();
    }
    const commit = added.status === 0 ? run(['commit', '-m', 'chore: upgrade remontoire templates to ' + version, '--', ...paths]) : added;
    if (commit.status !== 0) throw new Error('commit failed: ' + firstError(commit.stderr || commit.stdout));
    conflicts = p.files.filter((f) => f.state === 'conflict');
  } catch (e) {
    console.error('rmt upgrade: ' + String(e.message).split('\n')[0]);
    console.error('Discard the partial upgrade:\n' + discard);
    return 3;
  }
  console.log('Worktree: ' + relWtPath + ' (branch ' + br + ')');
  if (conflicts.length) {
    console.log('Conflicts:');
    for (const f of conflicts) console.log('  ' + f.path);
    console.log('Next: resolve the conflict markers in the worktree, commit, then rmt land');
    return 1;
  }
  console.log('Next: rmt land');
  return 0;
}

module.exports = { pickBase, mergeFile, planUpgrade, main };
