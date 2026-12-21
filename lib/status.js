const fs = require('fs');
const path = require('path');
const { loadConfig, hostList } = require('./config');
const { git, topLevel, commonDir, branch, winPath } = require('./git');
const { usageState, hhmm } = require('./usage');
const budget = require('./budget');
const coord = require('./coord');
const ap = require('./autopilot');
const goal = require('./goal');
const { addDated, tidy, serialize, caps, readModel, writeStatus, targetRootFor, parse, handoffItems } = require('./statusfile');
const { worktrees: taskWorktrees } = require('./land');
const { conflicts } = require('./mergecheck');

const MAX_CLASH_BRANCHES = 8;

function fmtUsageWindow(w) {
  if (!w || w.utilization == null) return 'n/a';
  const t = w.resets_at ? new Date(w.resets_at) : null;
  return Math.round(w.utilization) + '%' + (t && !isNaN(t) ? ' (resets ' + t.toLocaleString('sv').slice(5, 16) + ')' : '');
}

function formatUsageLine(s) {
  if (s.data) return '5h: ' + fmtUsageWindow(s.data.five_hour) + ', 7d: ' + fmtUsageWindow(s.data.seven_day);
  let m = s.error || 'usage unavailable';
  if (s.kind === 'limited' && s.blockedUntil > Date.now()) {
    if (m === 'HTTP 429') m += ': rate-limited until ' + hhmm(s.blockedUntil);
    else m += (/^HTTP /.test(m) ? ': failing' : '') + ', retry after ' + hhmm(s.blockedUntil);
  }
  return /^(HTTP |no claude|API billing)/.test(m) ? m : 'error: ' + m;
}

function describeGoal(g) {
  if (!g) return 'no goal';
  let s = g.text;
  if (g.task) s += ' (task: ' + g.task + ')';
  if (g.check) s += ' [check: ' + g.check + ']';
  if (g.doneAt) s += ' (done ' + g.doneAt + ')';
  return s;
}

function describeBudget(b) {
  if (!b) return 'n/a';
  if (b.level === 'off') return b.mode + ' off';
  if (b.level === 'no-session') return b.mode + ' limit ' + budget.fmt(b.mode, b.limit) + ' (no session id)';
  if (b.spend === null) return b.mode + ' unmeasured, limit ' + budget.fmt(b.mode, b.limit) + ' (estimate)';
  return budget.describe(b);
}

function gitLines(dir, args) {
  try {
    const out = git(dir, args);
    return out ? out.split(/\r?\n/).filter(Boolean) : [];
  } catch (e) {
    return [];
  }
}

function collectHandoffs(cwd, mainRoot, config, statusLines) {
  const roots = [];
  const seenRoots = new Set();
  const addRoot = (r) => {
    if (!r) return;
    const key = path.resolve(r).toLowerCase();
    if (seenRoots.has(key)) return;
    seenRoots.add(key);
    roots.push(r);
  };
  addRoot(topLevel(cwd));
  addRoot(mainRoot);
  for (const line of gitLines(mainRoot, ['worktree', 'list', '--porcelain'])) {
    if (line.startsWith('worktree ')) addRoot(line.slice(9).trim());
  }

  const found = [];
  const seenLines = new Set();
  for (const r of roots) {
    const p = path.join(r, config.state.status);
    let lines = null;
    if (path.resolve(r) === path.resolve(mainRoot) && statusLines) {
      lines = statusLines;
    } else if (fs.existsSync(p)) {
      try {
        lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      } catch (e) {}
    }
    if (!lines) continue;
    for (const item of handoffItems(parse(lines.join('\n')))) {
      const l = item.lines[0].replace(/^-\s+/, '');
      if (seenLines.has(l)) continue;
      seenLines.add(l);
      const m = /\b(\d{4}-\d{2}-\d{2})\b/.exec(l);
      found.push({ line: l, date: m ? m[1] : '', order: found.length });
    }
  }
  found.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.order - b.order));
  return found.slice(0, 2).map((x) => x.line);
}

// Task branches that would conflict with the base or with each other. Committed work only.
function branchClashes(mainRoot, config) {
  const out = [];
  try {
    const names = taskWorktrees(mainRoot, config).list.map((w) => w.branch).slice(0, MAX_CLASH_BRANCHES);
    const all = [config.git.base, ...names.filter((b) => b !== config.git.base)];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const files = conflicts(mainRoot, 'refs/heads/' + all[i], 'refs/heads/' + all[j]);
        if (files === null) return out;
        if (files.length) out.push({ a: all[i], b: all[j], files });
      }
    }
  } catch (e) {}
  return out;
}

async function catchup(cwd, mainRoot, config, statusLines, asJson) {
  const line1 = statusLines ? (statusLines[0] || '').trim() : null;
  const handoffs = collectHandoffs(cwd, mainRoot, config, statusLines);
  const sinceMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(handoffs[0] || '');
  const sinceDate = sinceMatch ? sinceMatch[1] : null;
  let curBranch = '';
  try {
    curBranch = branch(cwd);
  } catch (e) {}
  const dirty = gitLines(cwd, ['status', '--short']);
  const commitsSince = sinceDate ? gitLines(mainRoot, ['log', '--oneline', '--since=' + sinceDate + ' 00:00']) : [];
  const unmerged = gitLines(mainRoot, ['branch', '--format=%(refname:short)', '--no-merged', config.git.base]);
  const worktrees = gitLines(mainRoot, ['worktree', 'list']);
  const clashes = branchClashes(mainRoot, config);
  const sid = ap.sessionId();
  const goalObj = sid ? goal.readGoal(sid) : null;
  const coordLines = coord.status(cwd);

  if (asJson) {
    console.log(JSON.stringify({
      status: line1,
      handoffs,
      branch: curBranch || null,
      dirty,
      sinceDate,
      commitsSince,
      unmerged,
      worktrees,
      conflicts: clashes,
      goal: goalObj,
      coord: coordLines,
    }));
    return 0;
  }

  console.log('status: ' + (line1 || 'missing'));
  console.log('handoffs:' + (handoffs.length ? '\n' + handoffs.map((h) => '  ' + h).join('\n') : ' none'));
  console.log('branch: ' + (curBranch || 'unknown'));
  console.log('dirty: ' + (dirty.length ? dirty.length + ' file(s)\n' + dirty.map((d) => '  ' + d).join('\n') : 'clean'));
  if (sinceDate) console.log('commits_since ' + sinceDate + ':' + (commitsSince.length ? '\n' + commitsSince.map((c) => '  ' + c).join('\n') : ' none'));
  console.log('unmerged_vs_' + config.git.base + ': ' + (unmerged.length ? unmerged.join(', ') : 'none'));
  console.log('worktrees:\n' + (worktrees.length ? worktrees.map((w) => '  ' + w).join('\n') : '  none'));
  if (clashes.length) console.log('conflicts:\n' + clashes.map((c) => '  ' + c.a + ' and ' + c.b + ': ' + c.files.join(', ')).join('\n'));
  console.log('goal: ' + describeGoal(goalObj));
  console.log('coord:\n' + coordLines.map((l) => '  ' + l).join('\n'));
  return 0;
}

function subArgs(argv, allowed) {
  let noCommit = false;
  let dryRun = false;
  const pos = [];
  for (const a of argv) {
    if (a === '--no-commit') noCommit = true;
    else if (a === '--dry-run' && allowed.includes('--dry-run')) dryRun = true;
    else if (a.startsWith('-')) return { err: 'unknown flag: ' + a };
    else pos.push(a);
  }
  return { noCommit, dryRun, pos };
}

function subWho(cwd, config) {
  const w = coord.resolveWho(cwd, process.env);
  const who = String(w || 'status-add').replace(/[^A-Za-z0-9._-]/g, '-');
  return ['main', 'master', 'HEAD'].includes(who) || config.git.protected.includes(who) ? 'status-add' : who;
}

async function addCmd(cwd, config, argv) {
  const a = subArgs(argv, []);
  const usage = 'usage: rmt status add "<text>" [--no-commit]';
  if (a.err || a.pos.length !== 1) {
    console.error('rmt status: ' + (a.err || (a.pos.length ? 'unexpected argument: ' + a.pos[1] : 'missing text')));
    console.error(usage);
    return 2;
  }
  const lines = String(a.pos[0]).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) {
    console.error('rmt status: add text must be one line');
    console.error(usage);
    return 2;
  }
  const date = new Date().toISOString().slice(0, 10);
  const res = await writeStatus({
    cwd,
    config,
    who: subWho(cwd, config),
    mutate: (model) => {
      addDated(model, date, lines[0]);
      return { moved: [] };
    },
    commitMessage: 'docs(status): add dated line',
    noCommit: a.noCommit,
  });
  if (res.skipped) {
    console.error('rmt status: timed out waiting for status-md lock');
    return 2;
  }
  if (res.moved.length) console.log('moved ' + res.moved.length + ' line(s) to ' + config.state.archive);
  console.log('added dated line - ' + res.note);
  return 0;
}

async function tidyCmd(cwd, config, argv) {
  const a = subArgs(argv, ['--dry-run']);
  if (a.err || a.pos.length) {
    console.error('rmt status: ' + (a.err || 'unexpected argument: ' + a.pos[0]));
    console.error('usage: rmt status tidy [--dry-run] [--no-commit]');
    return 2;
  }
  const root = targetRootFor(cwd, config, a.noCommit);
  const probe = readModel(root, config);
  if (!probe) {
    console.log('nothing to tidy');
    return 0;
  }
  const raw = fs.readFileSync(path.join(root, config.state.status), 'utf8').replace(/\r\n/g, '\n');
  const preview = readModel(root, config);
  const previewMoved = tidy(preview, caps(config));
  if (!previewMoved.length && serialize(preview).trimEnd() === raw.trimEnd()) {
    console.log('nothing to tidy');
    return 0;
  }
  let moved = previewMoved;
  let note = '(dry run: nothing written)';
  if (!a.dryRun) {
    const res = await writeStatus({
      cwd,
      config,
      who: subWho(cwd, config),
      mutate: (model) => ({ moved: tidy(model, caps(config)) }),
      commitMessage: 'docs(status): tidy',
      noCommit: a.noCommit,
    });
    if (res.skipped) {
      console.error('rmt status: timed out waiting for status-md lock');
      return 2;
    }
    moved = res.moved;
    note = res.note;
  }
  for (const l of moved) console.log('moved: ' + l);
  if (moved.length) console.log('moved ' + moved.length + ' line(s) to ' + config.state.archive + ' - ' + note);
  else console.log('rewrote ' + config.state.status + ' in canonical shape - ' + note);
  return 0;
}

async function main(argv) {
  const cwd = winPath(process.cwd());
  const loaded = loadConfig(cwd);
  if (!loaded.root) {
    console.error('rmt status: not inside a git repository');
    return 3;
  }
  if (argv[0] === 'add') return addCmd(cwd, loaded.config, argv.slice(1));
  if (argv[0] === 'tidy') return tidyCmd(cwd, loaded.config, argv.slice(1));
  if (argv[0] === 'missed') {
    if (argv.length > 1) {
      console.error('usage: rmt status missed');
      return 2;
    }
    return require('./missed').main(cwd, loaded.config);
  }
  const asJson = argv.includes('--json');
  const isCatchup = argv.includes('--catchup');
  const bad = argv.find((a) => a !== '--json' && a !== '--catchup');
  if (bad) {
    console.error('rmt status: unknown argument: ' + bad);
    console.error('usage: rmt status [--json] [--catchup]');
    return 2;
  }

  const { config } = loaded;
  const mainRoot = path.dirname(commonDir(cwd));
  const checkoutRoot = topLevel(cwd);
  const statusFile = path.join(mainRoot, config.state.status);
  const wtStatusFile = path.join(checkoutRoot, config.state.status);
  let statusLines = null;
  try {
    if (fs.existsSync(statusFile)) statusLines = fs.readFileSync(statusFile, 'utf8').split(/\r?\n/);
    else if (checkoutRoot !== mainRoot && fs.existsSync(wtStatusFile)) statusLines = fs.readFileSync(wtStatusFile, 'utf8').split(/\r?\n/);
  } catch (e) {}

  if (isCatchup) return catchup(cwd, mainRoot, config, statusLines, asJson);

  const line1 = statusLines ? (statusLines[0] || '').trim() : null;
  const claudeEnabled = hostList(config).includes('claude');
  const sid = ap.sessionId();
  let usageObj = null;
  let usageText = null;
  let budgetObj = null;
  let autopilotObj = null;

  if (claudeEnabled) {
    const s = await usageState();
    usageText = formatUsageLine(s);
    usageObj = { kind: s.kind, data: s.data, error: s.error, line: usageText };
    if (sid) {
      budgetObj = await budget.state(cwd, sid, s.data);
    } else {
      const m = budget.mode(cwd);
      budgetObj = { mode: m, spend: null, limit: config.usage[m === 'usd' ? 'sessionUsd' : 'sessionPct'], frac: null, level: 'no-session' };
    }
    const L = ap.limits(cwd);
    autopilotObj = { on: sid ? ap.isOn(sid) : false, hasSession: !!sid, pause5h: L.limit5h, stop7d: L.limit7d };
  }

  const coordLines = coord.status(cwd);
  const goalObj = sid ? goal.readGoal(sid) : null;

  if (asJson) {
    console.log(JSON.stringify({
      status: line1,
      usage: usageObj,
      budget: budgetObj,
      coord: coordLines,
      goal: goalObj,
      autopilot: autopilotObj,
    }));
    return 0;
  }

  console.log('status: ' + (line1 || 'missing'));
  if (claudeEnabled) {
    console.log('usage: ' + usageText);
    console.log('budget: ' + describeBudget(budgetObj));
  }
  console.log('goal: ' + describeGoal(goalObj));
  if (claudeEnabled) {
    console.log('autopilot: ' + (autopilotObj.on ? 'on' : 'off') + ' (pause5h=' + autopilotObj.pause5h + '%, stop7d=' + autopilotObj.stop7d + '%)');
  }
  console.log('coord:\n' + coordLines.map((l) => '  ' + l).join('\n'));
  return 0;
}

module.exports = { main };
