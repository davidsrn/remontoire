const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { git, commonDir, topLevel, branch, winPath } = require('./git');
const { loadConfig } = require('./config');
const { planReminder } = require('./plan');
const { killTree } = require('./shell');
const { supersede } = require('./supersede');
const { commitLines, branchLines } = require('./diff');
const { MARKER, secretsIn, listSecrets } = require('./secrets');
const { testChanges } = require('./testcheck');
const { conflicts } = require('./mergecheck');
const coord = require('./coord');
const { readModel, writeStatus, retire, addDated, canWriteMainRoot, isGitIgnored } = require('./statusfile');

function ghCmd(args) {
  const gh = process.env.RMT_GH || 'gh';
  const isScript = gh.endsWith('.js');
  return [isScript ? process.execPath : gh, isScript ? [gh, ...args] : args];
}

function ghRun(args, cwd, defaultTimeout = 8000) {
  const [cmd, argv] = ghCmd(args);
  const r = spawnSync(cmd, argv, {
    cwd,
    encoding: 'utf8',
    timeout: Number(process.env.RMT_GH_TIMEOUT_MS) || defaultTimeout,
  });
  return { code: r.error ? null : r.status, stdout: r.stdout || '', missing: !!(r.error && r.error.code === 'ENOENT') };
}

const MERGED_PR_LIMIT = 200;

function seconds(ms) {
  return +(ms / 1000).toFixed(1);
}

function mergedPrs(cwd, timeoutMs, reportMs = timeoutMs) {
  const limit = Number(process.env.RMT_GH_TIMEOUT_MS) || timeoutMs;
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let child = null;
    const finish = (prs, skipped) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ prs, skipped });
    };
    const [cmd, argv] = ghCmd(['pr', 'list', '--state', 'merged', '--limit', String(MERGED_PR_LIMIT), '--json', 'headRefName,headRefOid,number,mergedAt,title']);
    try {
      child = spawn(cmd, argv, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      return finish([], 'gh not found');
    }
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => finish([], e.code === 'ENOENT' ? 'gh not found' : 'gh could not start'));
    child.on('close', (code) => {
      if (code !== 0) return finish([], 'gh failed (exit ' + code + ')');
      try {
        const prs = JSON.parse(out);
        if (Array.isArray(prs)) return finish(prs, null);
      } catch (e) {}
      finish([], 'gh returned unreadable output');
    });
    timer = setTimeout(() => {
      killTree(child);
      child.stdout.destroy();
      child.unref();
      finish([], 'gh timed out after ' + seconds(process.env.RMT_GH_TIMEOUT_MS ? limit : reportMs) + ' s');
    }, limit);
  });
}

function norm(p) {
  let n = path.resolve(winPath(p));
  try {
    n = fs.realpathSync.native(n);
  } catch (e) {}
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

function worktrees(root, config) {
  const mainRoot = path.dirname(commonDir(root));
  const base = norm(path.join(mainRoot, config.git.worktreeDir)) + path.sep;
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.branch && (norm(cur.path) + path.sep).startsWith(base)) out.push(cur);
    cur = null;
  };
  for (const line of git(mainRoot, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) cur = { path: line.slice(9).trim(), branch: null, sha: null, locked: false };
    else if (line.startsWith('HEAD ') && cur) cur.sha = line.slice(5).trim();
    else if (line.startsWith('branch ') && cur) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (/^locked(\s|$)/.test(line) && cur) cur.locked = true;
    else if (line.trim() === '') flush();
  }
  flush();
  return { mainRoot, list: out };
}

function branchHasOwnCommits(mainRoot, br, brSha, base, baseSha) {
  let entries = [];
  try {
    const out = git(mainRoot, ['log', '-g', '--format=%H%x09%gs', 'refs/heads/' + br]);
    entries = out
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t'));
  } catch (e) {}
  if (entries.length > 0) {
    const ownRe = /^(?:commit(?:\s*\([^)]+\))?|cherry-pick):/i;
    const hasOwn = entries.some(([, subj]) => ownRe.test(subj || ''));
    if (!hasOwn) return false;
    const oldest = entries[entries.length - 1];
    if (/^branch:\s*Created from\b/i.test(oldest[1] || '') && brSha === oldest[0]) return false;
    return true;
  }
  if (brSha === baseSha) return false;
  const secondParents = new Set();
  const merges = git(mainRoot, ['log', '--first-parent', '--merges', '--format=%P', 'refs/heads/' + base]);
  for (const line of merges.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.trim().split(/\s+/);
    for (const p of parts.slice(1)) secondParents.add(p);
  }
  const spine = git(mainRoot, ['rev-list', '--first-parent', 'refs/heads/' + base]);
  const firstParentSpine = new Set(spine.split('\n').filter(Boolean));
  return secondParents.has(brSha) && !firstParentSpine.has(brSha);
}

function isLocallyMerged(mainRoot, br, base) {
  let brSha;
  let baseSha;
  try {
    brSha = git(mainRoot, ['rev-parse', '--verify', 'refs/heads/' + br]);
    baseSha = git(mainRoot, ['rev-parse', '--verify', 'refs/heads/' + base]);
  } catch (e) {
    return false;
  }
  if (spawnSync('git', ['-C', mainRoot, 'merge-base', '--is-ancestor', brSha, baseSha], { stdio: 'ignore' }).status !== 0) {
    return false;
  }
  return branchHasOwnCommits(mainRoot, br, brSha, base, baseSha);
}

async function mergedList(root, ghTimeoutMs, wholeStep = false, wantPrs = false, reportMs = ghTimeoutMs) {
  const { config } = loadConfig(root);
  const { base, mode } = config.git;
  const { mainRoot, list } = worktrees(root, config);
  const deadline = wholeStep ? Date.now() + ghTimeoutMs : Infinity;
  const timedOut = () => 'timed out after ' + seconds(reportMs) + ' s';
  let candidates = new Set();
  let baseSha = null;
  try {
    baseSha = git(mainRoot, ['rev-parse', '--verify', 'refs/heads/' + base]);
    candidates = new Set(git(mainRoot, ['for-each-ref', '--merged=refs/heads/' + base, '--format=%(refname)', 'refs/heads/']).split('\n').filter(Boolean));
  } catch (e) {}
  const local = new Set();
  for (const w of list) {
    if (!candidates.has('refs/heads/' + w.branch)) continue;
    if (Date.now() > deadline) return { mainRoot, merged: list.filter((x) => local.has(x)), skipped: timedOut(), truncated: false, limited: false, prs: null, checked: true };
    if (branchHasOwnCommits(mainRoot, w.branch, w.sha, base, baseSha)) local.add(w);
  }
  let skipped = null;
  let truncated = false;
  let limited = false;
  let prs = null;
  const merged = new Set(local);
  const rest = list.filter((w) => !local.has(w));
  if (mode !== 'local' && (rest.length || (wantPrs && hasOrigin(mainRoot)))) {
    const left = deadline - Date.now();
    if (left <= 0) skipped = timedOut();
    else {
      const r = await mergedPrs(mainRoot, wholeStep ? left : ghTimeoutMs, reportMs);
      skipped = r.skipped;
      if (!skipped) prs = r.prs;
      for (const w of rest) if (r.prs.some((pr) => pr.headRefName === w.branch && pr.headRefOid === w.sha)) merged.add(w);
      limited = !skipped && r.prs.length >= MERGED_PR_LIMIT;
      truncated = limited && rest.some((w) => !merged.has(w));
    }
  }
  return { mainRoot, merged: list.filter((w) => merged.has(w)), skipped, truncated, limited, prs, checked: mode !== 'local' && rest.length > 0 };
}

async function mergedWorktrees(root, timeoutMs = 4000, wantPrs = false, reportMs = timeoutMs) {
  const m = await mergedList(root, timeoutMs, true, wantPrs, reportMs);
  return { branches: m.merged.map((w) => w.branch), skipped: m.skipped, prs: m.prs, checked: m.checked };
}

function hasOrigin(dir) {
  return git(dir, ['remote']).split('\n').includes('origin');
}

function isSafeOrphan(dirPath) {
  let items;
  try {
    items = fs.readdirSync(dirPath);
  } catch (e) {
    return false;
  }
  if (items.length === 0) return true;
  if (items.length !== 1 || items[0] !== '.git') return false;
  const dotGit = path.join(dirPath, '.git');
  try {
    if (!fs.statSync(dotGit).isFile()) return false;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    if (!m) return false;
    return !fs.existsSync(path.resolve(dirPath, winPath(m[1].trim())));
  } catch (e) {
    return false;
  }
}

const LANDED_MESSAGE = 'Task landed: its STATUS handoff was retired and a dated line added. Run rmt handoff only if follow-up work stays open, and suggest a new session for the next task (continuation prompt).';
const NO_STATUS_MESSAGE = 'Task landed (no STATUS.md, nothing retired). Run rmt handoff only if follow-up work stays open, and suggest a new session for the next task (continuation prompt).';

function tokenIn(line, br) {
  const esc = br.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^A-Za-z0-9._/-])' + esc + '($|[^A-Za-z0-9._/-])').test(line);
}

function oneLine(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function tipSubject(mainRoot, ref) {
  try {
    return git(mainRoot, ['log', '-1', '--format=%s', ref]);
  } catch (e) {
    return '';
  }
}

async function retireLanded(mainRoot, config, branches, subjects = {}) {
  const tags = branches.map((br) => ({ br, who: br.replace(/[^A-Za-z0-9._-]/g, '-') }));
  const matches = (item) => tags.some((t) => item.tag === t.br || item.key === t.who);
  const model = readModel(mainRoot, config);
  if (!model) return { message: NO_STATUS_MESSAGE, committed: false };
  const open = model.items.filter((i) => i.kind === 'handoff' && matches(i)).map((i) => i.key);
  const skip = (reason) => ({
    committed: false,
    message:
      'Task landed, but STATUS.md was not updated (' + reason + '). From a checkout where committing is allowed, close ' +
      (open.length ? open.join(', ') : 'its handoff') + ' with rmt handoff --done "<summary>" (or --takes-over <who>).',
  });
  const files = [config.state.status, config.state.archive];
  if (!files.every((p) => isGitIgnored(mainRoot, p)) && !canWriteMainRoot(mainRoot, config, files)) return skip('STATUS.md cannot be committed on ' + config.git.base);
  const date = new Date().toISOString().slice(0, 10);
  let landWho = 'land';
  try {
    landWho = String(coord.resolveWho(mainRoot, process.env) || 'land').replace(/[^A-Za-z0-9._-]/g, '-');
  } catch (e) {}
  let res;
  try {
    res = await writeStatus({
      cwd: mainRoot,
      config,
      who: 'land',
      commitMessage: 'docs(status): retire landed handoffs',
      mutate: (m) => {
        const moved = retire(m, matches);
        const fresh = tags.filter((t) => !m.items.some((i) => i.kind === 'dated' && i.lines.some((l) => tokenIn(l, t.br))));
        const said = (t) => oneLine(subjects[t.br]);
        if (fresh.length === 1) addDated(m, date, fresh[0].br + ' landed' + (said(fresh[0]) ? ': ' + said(fresh[0]) : ''));
        else if (fresh.length) addDated(m, date, 'Landed: ' + fresh.map((t) => t.br + (said(t) ? ' (' + said(t) + ')' : '')).join(', '));
        moved.push(...supersede(m, { mainRoot, config, who: landWho }).moved);
        return { moved };
      },
    });
  } catch (e) {
    return skip('the STATUS commit failed: ' + String((e && e.message) || e).split('\n')[0]);
  }
  if (res.skipped) return skip('the status-md lock timed out');
  return { message: LANDED_MESSAGE, committed: /^committed /.test(res.note) };
}

async function cleanup(root) {
  const { config } = loadConfig(root);
  const mainRoot = path.dirname(commonDir(root));
  try {
    git(mainRoot, ['worktree', 'prune']);
  } catch (e) {}
  const m = await mergedList(root, 20000, false, true);
  const { merged, skipped, truncated } = m;
  if (skipped) console.log('GitHub check skipped (' + skipped + '): only worktrees merged locally were considered');
  else if (truncated) console.log('Only the ' + MERGED_PR_LIMIT + ' most recent merged PRs were checked; older merged worktrees may be kept.');
  process.chdir(mainRoot);
  const subjects = {};
  for (const w of merged) {
    const pr = (m.prs || []).find((p) => p.headRefName === w.branch && p.headRefOid === w.sha);
    subjects[w.branch] = (pr && pr.title) || tipSubject(mainRoot, w.sha);
  }
  for (const w of merged) {
    const reminder = planReminder(mainRoot, config, w.branch);
    if (reminder) console.log(reminder);
    try {
      git(mainRoot, ['worktree', 'remove', w.path]);
    } catch (e) {
      console.log('kept ' + w.branch + ' (worktree remove failed: dirty or locked)');
      continue;
    }
    try {
      git(mainRoot, ['branch', '-d', w.branch]);
      console.log('removed ' + w.branch);
    } catch (e) {
      console.log('removed ' + w.branch + ' worktree (branch kept: not fully merged locally)');
    }
  }
  const { mergedBranches, mergedHandoffs } = require('./missed');
  const skip = new Set([config.git.base, ...config.git.protected]);
  const landed = new Set(merged.map((w) => w.branch));
  for (const h of mergedHandoffs(mainRoot, config, mergedBranches(mainRoot, config, m, skip))) for (const b of h.branches) {
    landed.add(b.name);
    if (!subjects[b.name] && b.title) subjects[b.name] = b.title;
  }
  if (landed.size) {
    const retired = await retireLanded(mainRoot, config, [...landed], subjects);
    console.log(retired.message);
    if (retired.committed && config.git.mode !== 'local' && hasOrigin(mainRoot)) console.log('STATUS change committed on ' + config.git.base + '; push it with git push origin ' + config.git.base);
  }
  const wtBase = path.join(mainRoot, config.git.worktreeDir);
  if (fs.existsSync(wtBase) && fs.statSync(wtBase).isDirectory()) {
    const registered = new Set();
    for (const line of git(mainRoot, ['worktree', 'list', '--porcelain']).split('\n')) {
      if (line.startsWith('worktree ')) registered.add(norm(line.slice(9).trim()));
    }
    const prefix = config.git.worktreeDir.replace(/\\/g, '/') + '/';
    for (const entry of fs.readdirSync(wtBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(wtBase, entry.name);
      if (registered.has(norm(dirPath))) continue;
      const rel = prefix + entry.name;
      if (isSafeOrphan(dirPath)) {
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
        } catch (e) {}
        if (!fs.existsSync(dirPath)) console.log('removed orphan dir ' + rel);
        else console.log('kept orphan dir ' + rel + ' (locked by another process)');
      } else {
        console.log('unregistered worktree dir ' + rel + ' (non-empty, kept)');
      }
    }
  }
  return 0;
}

function hasRef(dir, ref) {
  return spawnSync('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', ref], { stdio: 'ignore' }).status === 0;
}

// Checks before anything is pushed or merged. A secret stops the landing; the rest is reported, and the caller decides about conflicts.
function preflight(config, dir, br) {
  const { base, mode } = config.git;
  const remote = 'refs/remotes/origin/' + base;
  if (mode !== 'local' && hasOrigin(dir)) spawnSync('git', ['-C', dir, 'fetch', '--quiet', 'origin', base], { stdio: 'ignore', timeout: 20000 });
  const bases = ['refs/heads/' + base, remote].filter((r) => hasRef(dir, r));
  const head = 'refs/heads/' + br;
  if (!bases.length) return { ok: true, files: [] };
  const target = mode !== 'local' && bases.includes(remote) ? remote : bases[0];
  const name = target === remote ? 'origin/' + base : base;
  try {
    const hits = secretsIn(commitLines(dir, head, bases), config);
    if (hits.length) {
      console.error('rmt land: stopped, these commits add what looks like a secret:\n' + listSecrets(hits));
      console.error('Deleting it in a new commit is not enough, because the old commit would still be pushed or merged: rewrite the branch without it, and replace the key if it was ever shared. For a fake key in a test, put ' + MARKER + ' on that line in the commit that adds it, or add the file to guard.secretsAllow.');
      return { ok: false, files: [] };
    }
  } catch (e) {
    console.error('rmt land: the secret scan did not run (' + String(e.message).split('\n')[0] + ')');
  }
  try {
    const t = testChanges(branchLines(dir, target, head));
    if (t.skips.length) console.log('TESTS SKIPPED: ' + br + ' adds skip or only markers at ' + t.skips.slice(0, 10).join(', ') + (t.skips.length > 10 ? ' and ' + (t.skips.length - 10) + ' more' : '') + '. Say why in the PR or commit, or remove them.');
    if (t.fewer) console.log('FEWER TESTS: ' + br + ' removes ' + t.fewer + ' more test' + (t.fewer === 1 ? '' : 's') + ' than it adds. Say why in the PR or commit, or restore them.');
  } catch (e) {}
  const files = conflicts(dir, target, head);
  if (files === null) console.log('Conflict check skipped (it needs git 2.38 or later).');
  const behind = Number(git(dir, ['rev-list', '--count', target, '--not', head]));
  if (behind) console.log('BEHIND BASE: ' + name + ' has ' + behind + ' commit' + (behind === 1 ? '' : 's') + ' that ' + br + ' does not. Merge ' + name + ' into it and run the checks again before merging.');
  return { ok: true, files: files || [], name };
}

async function withLandLock(mainRoot, dir, br, fn) {
  let cDir = null;
  try {
    cDir = coord.coordDir(mainRoot);
  } catch (e) {}
  if (!cDir || !fs.existsSync(cDir)) return fn();
  const env = { ...process.env, COORD_WHO: coord.resolveWho(dir) || br };
  const opts = { cwd: mainRoot, env, quiet: true };
  const why = 'landing ' + br;
  if ((await coord.run(['claim', 'land', why], opts)) !== 0) {
    console.error('waiting for the land lock (another session is landing)');
    if ((await coord.run(['wait', 'land', why, String(Number(process.env.RMT_LAND_WAIT) || 300)], opts)) !== 0) {
      console.error('rmt land: timed out waiting for the land lock; see rmt coord status');
      return 1;
    }
  }
  try {
    return await fn();
  } finally {
    await coord.run(['release', 'land'], opts);
  }
}

function isMerging(root) {
  return fs.existsSync(path.resolve(root, git(root, ['rev-parse', '--git-path', 'MERGE_HEAD'])));
}

function undoMerge(mainRoot, base) {
  const files = git(mainRoot, ['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
  if (files.length) console.error('conflicts: ' + files.join(', '));
  try {
    git(mainRoot, ['merge', '--abort']);
    console.error('The merge was aborted, so the main checkout is as before. Merge ' + base + ' into the task branch, fix it there, then run rmt land --run again.');
  } catch (e) {
    console.error('git merge --abort failed: the main checkout ' + mainRoot + ' is still mid-merge, finish or abort it by hand.');
  }
}

async function localLand(config, mainRoot, wtPath, br, run) {
  const steps = [['merge', '--no-ff', br]];
  steps.push(['worktree', 'remove', wtPath]);
  const pre = preflight(config, wtPath, br);
  if (!pre.ok) return 1;
  for (const s of steps) console.log('git -C ' + mainRoot + ' ' + s.join(' '));
  if (pre.files.length) {
    console.error('rmt land: nothing was merged, ' + br + ' conflicts with ' + pre.name + ' in: ' + pre.files.join(', '));
    console.error('Merge ' + pre.name + ' into the task branch, fix it there, then run rmt land --run again.');
    return 1;
  }
  if (!run) {
    console.log('Re-run with --run to execute these steps.');
    return 0;
  }
  const current = branch(mainRoot);
  if (current !== config.git.base) {
    console.error('main checkout is on ' + current + ', not ' + config.git.base + '; check out ' + config.git.base + ' first');
    return 1;
  }
  process.chdir(mainRoot);
  const subjects = { [br]: tipSubject(mainRoot, br) };
  const wasMerging = isMerging(mainRoot);
  let retired;
  let warning = null;
  for (const s of steps) {
    try {
      git(mainRoot, s);
    } catch (e) {
      if (s[0] !== 'worktree') {
        console.error('rmt land: failed: git ' + s.join(' '));
        if (!wasMerging && isMerging(mainRoot)) undoMerge(mainRoot, config.git.base);
        return 1;
      }
      try {
        git(mainRoot, ['worktree', 'prune']);
      } catch (e2) {}
      if (isSafeOrphan(wtPath)) {
        try {
          fs.rmSync(wtPath, { recursive: true, force: true });
        } catch (e2) {}
      }
      if (fs.existsSync(wtPath)) warning = 'rmt land: merged, but could not remove worktree ' + wtPath + ' (in use?); remove it later with rmt land --cleanup or by hand';
    }
    if (s[0] === 'merge') retired = await retireLanded(mainRoot, config, [br], subjects);
  }
  if (warning) console.error(warning);
  const reminder = planReminder(mainRoot, config, br);
  if (reminder) console.log(reminder);
  console.log(retired.message);
  return 0;
}

function reviewerMissingOnBase(wtPath, base) {
  const rel = '.claude/agents/reviewer.md';
  if (!fs.existsSync(path.join(wtPath, rel))) return false;
  const refs = [base];
  if (git(wtPath, ['branch', '-r']).split('\n').some((l) => l.trim() === 'origin/' + base)) refs.push('origin/' + base);
  return !refs.some((ref) => {
    try {
      git(wtPath, ['cat-file', '-e', ref + ':' + rel]);
      return true;
    } catch (e) {
      return false;
    }
  });
}

function prLand(config, wtPath, br) {
  const base = config.git.base;
  const manual = () => {
    console.log('Manual steps:');
    console.log('  git push -u origin ' + br);
    console.log('  gh pr create --base ' + base + ' --fill');
  };
  if (!hasOrigin(wtPath)) {
    console.error('rmt land: no origin remote');
    manual();
    return 1;
  }
  if (ghRun(['--version'], wtPath).missing) {
    console.error('rmt land: gh not found');
    manual();
    return 1;
  }
  const pre = preflight(config, wtPath, br);
  if (!pre.ok) return 1;
  if (pre.files.length) console.log('CONFLICTS: ' + br + ' conflicts with ' + pre.name + ' in: ' + pre.files.join(', ') + '. Merge ' + pre.name + ' into it and fix them before merging.');
  const push = spawnSync('git', ['-C', wtPath, 'push', '-u', 'origin', br], { stdio: 'ignore', timeout: 60000 });
  if (push.error || push.status !== 0) {
    console.error('rmt land: git push failed');
    return 1;
  }
  console.log('pushed ' + br);
  if (ghRun(['pr', 'view', '--json', 'number'], wtPath).code === 0) {
    console.log('PR already exists for ' + br);
  } else {
    const c = ghRun(['pr', 'create', '--base', base, '--fill'], wtPath, 30000);
    if (c.code !== 0) {
      console.error('rmt land: gh pr create failed');
      return 1;
    }
    process.stdout.write(c.stdout);
  }
  if (config.git.merge === 'auto') {
    console.log('Merge is auto. Next steps (rmt land does not merge):');
    if (reviewerMissingOnBase(wtPath, base)) {
      console.log('  1. The reviewer agent is not on ' + base + ' yet, so delegate the review to a general-purpose agent whose prompt is the body of .claude/agents/reviewer.md from this branch. It posts its verdict: gh pr comment <pr> --body "PASS|FAIL: <reason>"');
    } else {
      console.log('  1. A delegated reviewer reviews the diff and posts its verdict: gh pr comment <pr> --body "PASS|FAIL: <reason>"');
    }
    console.log('  2. On PASS and green checks (gh pr checks <pr>), the main session runs: gh pr merge --merge --delete-branch <pr>. Merge one PR at a time; for the next one, run rmt land again first: it says whether the branch conflicts with or is behind the new base.');
    console.log('  3. Then clean up the worktree: rmt land --cleanup');
  }
  return 0;
}

async function main(argv) {
  const { config, root } = loadConfig(process.cwd());
  if (!root) {
    console.error('rmt land: not inside a git repository');
    return 3;
  }
  if (argv.includes('--cleanup')) return await cleanup(root);
  let br;
  let mainRoot;
  let wtPath;
  try {
    br = branch(root);
    wtPath = topLevel(root);
    mainRoot = path.dirname(commonDir(root));
  } catch (e) {
    console.error('rmt land: no commits in this repository');
    return 3;
  }
  if (br === config.git.base || br === 'HEAD') {
    console.error('rmt land: on ' + br + '; run it from a task branch worktree');
    return 1;
  }
  if (config.git.mode === 'local') {
    const run = argv.includes('--run');
    const go = () => localLand(config, mainRoot, wtPath, br, run);
    return run ? await withLandLock(mainRoot, wtPath, br, go) : await go();
  }
  return prLand(config, wtPath, br);
}

module.exports = { main, mergedWorktrees, isLocallyMerged, mergedList, worktrees, MERGED_PR_LIMIT };
