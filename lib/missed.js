const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { git, commonDir } = require('./git');
const { readPlan, planCheck } = require('./plan');
const { readModel, handoffItems } = require('./statusfile');
const { mergedList, worktrees, isLocallyMerged, MERGED_PR_LIMIT } = require('./land');

function prepare(mainRoot, config) {
  const { base } = config.git;
  const days = config.git.idleBranchDays;
  const skip = new Set([base, ...config.git.protected]);
  let plan = readPlan(mainRoot, config);
  if (!plan.texts.some((t) => /^\s*[-*]\s+\[ \]\s/m.test(t))) plan = null;
  const idle = [];
  if (days > 0) {
    try {
      git(mainRoot, ['rev-parse', '--verify', 'refs/heads/' + base]);
      const cutoff = Date.now() / 1000 - days * 86400;
      const out = git(mainRoot, ['for-each-ref', '--no-merged=refs/heads/' + base, '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', 'refs/heads/']);
      for (const line of out.split('\n').filter(Boolean)) {
        const [ref, sha, time] = line.split('\t');
        const branch = ref.replace(/^refs\/heads\//, '');
        if (!skip.has(branch) && Number(time) < cutoff) idle.push({ branch, sha, time: Number(time) });
      }
    } catch (e) {}
  }
  return { plan, idle, skip, days };
}

function mergedFromPrs(prs) {
  return prs.map((p) => ({ name: p.headRefName, pr: p.number, oid: p.headRefOid, mergedAt: p.mergedAt, title: p.title }));
}

function planGroups(plan, merged, skip = new Set()) {
  const out = { tick: new Map(), missing: new Map(), waiting: new Map() };
  if (!plan) return { tick: [], missing: [], waiting: [] };
  const add = (map, id, label, extra, m) => {
    if (!map.has(id)) map.set(id, { label, extra, branches: [] });
    const g = map.get(id);
    if (!g.branches.some((b) => b.name === m.name && b.pr === m.pr)) g.branches.push(m);
  };
  for (const m of merged) {
    if (skip.has(m.name)) continue;
    const c = planCheck(plan.texts, m.name);
    if (!c) continue;
    const ref = c.key.sub ? c.key.id + ' ' + c.key.sub : c.key.id;
    if (c.kind === 'tick') add(out.tick, c.text, c.text, null, m);
    else if (c.kind === 'missing') add(out.missing, ref, ref, null, m);
    else if (c.kind === 'waiting') add(out.waiting, c.text, ref, c.left, m);
  }
  return { tick: [...out.tick.values()], missing: [...out.missing.values()], waiting: [...out.waiting.values()] };
}

function idleLeft(idle, prs) {
  if (!prs) return idle;
  return idle.filter((b) => !prs.some((p) => p.headRefName === b.branch && p.headRefOid === b.sha));
}

function briefLine(prep, prs) {
  const parts = [];
  if (prs && prep.plan) {
    const n = planGroups(prep.plan, mergedFromPrs(prs), prep.skip).tick.length;
    if (n) parts.push(n + ' PLAN item' + (n === 1 ? '' : 's') + ' with merged work, not ticked');
  }
  const idle = idleLeft(prep.idle, prs).length;
  if (idle) parts.push(idle + ' branch' + (idle === 1 ? '' : 'es') + ' idle ' + prep.days + '+ days');
  return parts.length ? 'Missed work: ' + parts.join(', ') + '; run rmt status missed' : null;
}

function dirtyFiles(dir) {
  const r = spawnSync('git', ['-C', dir, 'status', '--porcelain', '-z', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) return null;
  const parts = r.stdout.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2);
    files.push(parts[i].slice(3));
    if (/[RC]/.test(code)) i++;
  }
  return files;
}

function keptDetail(w) {
  const bits = [];
  if (w.locked) bits.push('locked');
  const files = fs.existsSync(w.path) ? dirtyFiles(w.path) : [];
  if (!files) bits.push('git status failed');
  else if (files.length) {
    const shown = files.slice(0, 5).join(', ') + (files.length > 5 ? ' +' + (files.length - 5) + ' more' : '');
    bits.push(files.length + ' file' + (files.length === 1 ? '' : 's') + ': ' + shown);
  }
  return bits.join(', ');
}

function section(title, rows) {
  if (!rows.length) return [];
  const w = Math.max(...rows.map((r) => r[0].length));
  return [title + ' (' + rows.length + ')', ...rows.map((r) => '  ' + r[0].padEnd(w) + '  ' + r[1])];
}

function branchList(g) {
  return g.branches.map((b) => b.name + (b.pr ? ' (PR #' + b.pr + ')' : '')).join(', ');
}

function localMerged(mainRoot, config, skip) {
  const { base } = config.git;
  let refs = [];
  try {
    refs = git(mainRoot, ['for-each-ref', '--merged=refs/heads/' + base, '--format=%(refname)', 'refs/heads/']).split('\n').filter(Boolean);
  } catch (e) {}
  return refs
    .map((r) => r.replace(/^refs\/heads\//, ''))
    .filter((b) => !skip.has(b) && isLocallyMerged(mainRoot, b, base))
    .map((name) => ({ name, pr: null }));
}

function mergedBranches(mainRoot, config, m, skip) {
  if (!m.prs) return localMerged(mainRoot, config, skip);
  const merged = mergedFromPrs(m.prs);
  for (const w of m.merged) if (!merged.some((x) => x.name === w.branch)) merged.push({ name: w.branch, pr: null });
  return merged;
}

function provenMerge(mainRoot, item, m) {
  if (!m.pr) return true;
  let tip = null;
  try {
    tip = git(mainRoot, ['rev-parse', '--verify', 'refs/heads/' + item.tag]);
  } catch (e) {}
  if (tip) {
    if (tip === m.oid) return true;
    return !!m.oid && spawnSync('git', ['-C', mainRoot, 'merge-base', '--is-ancestor', tip, m.oid], { stdio: 'ignore' }).status === 0;
  }
  return !!m.mergedAt && !!item.date && m.mergedAt.slice(0, 10) >= item.date;
}

function mergedHandoffs(mainRoot, config, merged) {
  const model = readModel(mainRoot, config);
  if (!model) return [];
  const rows = [];
  for (const item of handoffItems(model)) {
    if (!item.tag) continue;
    const g = merged.filter((m) => m.name === item.tag && provenMerge(mainRoot, item, m));
    if (g.length) rows.push({ item, branches: g });
  }
  return rows;
}

async function main(cwd, config) {
  process.env.GIT_OPTIONAL_LOCKS = '0';
  const mainRoot = path.dirname(commonDir(cwd));
  const prep = prepare(mainRoot, config);
  const m = await mergedList(cwd, 20000, false, true);
  const lines = [];
  if (!m.prs) {
    const reason = m.skipped || (config.git.mode === 'local' ? 'local mode' : 'no origin remote');
    lines.push('Partial list (' + reason + '): only branches that git proves merged were checked');
  }
  const merged = mergedBranches(mainRoot, config, m, prep.skip);
  if (m.limited) lines.push('Only the ' + MERGED_PR_LIMIT + ' most recent merged PRs were checked.');
  const groups = planGroups(prep.plan, merged, prep.skip);
  const cut = (s) => (s.length > 60 ? s.slice(0, 60) : s);
  const hasWt = new Set(worktrees(cwd, config).list.map((w) => w.branch));
  const date = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  const kept = m.merged.map((w) => [w.branch, keptDetail(w)]).filter((r) => r[1]);
  const sections = [
    section('PLAN items with merged work, not ticked', groups.tick.map((g) => [cut(g.label), branchList(g)])),
    section('Merged branches with no PLAN line', groups.missing.map((g) => [g.label, branchList(g)])),
    section('Waiting for a manual check', groups.waiting.map((g) => [cut(g.label), g.extra])),
    section('Handoffs for merged branches', mergedHandoffs(mainRoot, config, merged).map((h) => [h.item.key, branchList(h)])),
    section('Unmerged branches idle for ' + prep.days + '+ days', idleLeft(prep.idle, m.prs).map((b) => [b.branch, 'last commit ' + date(b.time) + (hasWt.has(b.branch) ? ', has a worktree' : '')])),
    section('Merged worktrees that cleanup keeps', kept),
  ].filter((s) => s.length);
  for (const s of sections) lines.push(...s);
  if (!sections.length) lines.push('nothing missed');
  console.log(lines.join('\n'));
  return 0;
}

module.exports = { mergedBranches, mergedHandoffs, prepare, planGroups, idleLeft, briefLine, main };
