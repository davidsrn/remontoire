const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { git, commonDir, topLevel, branch, winPath } = require('./git');
const { loadConfig } = require('./config');
const { planReminder } = require('./plan');

function ghRun(args, cwd, defaultTimeout = 8000) {
  const gh = process.env.RMT_GH || 'gh';
  const isScript = gh.endsWith('.js');
  const r = spawnSync(isScript ? process.execPath : gh, isScript ? [gh, ...args] : args, {
    cwd,
    encoding: 'utf8',
    timeout: Number(process.env.RMT_GH_TIMEOUT_MS) || defaultTimeout,
  });
  return { code: r.error ? null : r.status, stdout: r.stdout || '', missing: !!(r.error && r.error.code === 'ENOENT') };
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
    if (line.startsWith('worktree ')) cur = { path: line.slice(9).trim(), branch: null };
    else if (line.startsWith('branch ') && cur) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (line.trim() === '') flush();
  }
  flush();
  return { mainRoot, list: out };
}

function mergedList(root) {
  const { config } = loadConfig(root);
  const { mainRoot, list } = worktrees(root, config);
  const merged = [];
  for (const w of list) {
    const r = ghRun(['pr', 'view', '--json', 'state'], w.path);
    if (r.code !== 0) continue;
    try {
      if (JSON.parse(r.stdout).state === 'MERGED') merged.push(w);
    } catch (e) {}
  }
  return { mainRoot, merged };
}

function mergedWorktrees(root) {
  return mergedList(root).merged.map((w) => w.branch);
}

function hasOrigin(dir) {
  return git(dir, ['remote']).split('\n').includes('origin');
}

function cleanup(root) {
  const { mainRoot, merged } = mergedList(root);
  const { config } = loadConfig(root);
  process.chdir(mainRoot);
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
  return 0;
}

function localLand(config, mainRoot, wtPath, br, run) {
  const steps = [['merge', '--no-ff', br]];
  if (hasOrigin(mainRoot)) steps.push(['push', 'origin', config.git.base]);
  steps.push(['worktree', 'remove', wtPath]);
  for (const s of steps) console.log('git -C ' + mainRoot + ' ' + s.join(' '));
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
  for (const s of steps) {
    try {
      git(mainRoot, s);
    } catch (e) {
      console.error('rmt land: failed: git ' + s.join(' '));
      return 1;
    }
  }
  const reminder = planReminder(mainRoot, config, br);
  if (reminder) console.log(reminder);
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
    console.log('  2. On PASS and green checks (gh pr checks <pr>), the main session runs: gh pr merge --merge --delete-branch <pr>');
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
  if (argv.includes('--cleanup')) return cleanup(root);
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
  if (config.git.mode === 'local') return localLand(config, mainRoot, wtPath, br, argv.includes('--run'));
  return prLand(config, wtPath, br);
}

module.exports = { main, mergedWorktrees };
