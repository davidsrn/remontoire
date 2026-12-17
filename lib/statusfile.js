const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { git, topLevel, commonDir, branch } = require('./git');
const { match } = require('./glob');
const coord = require('./coord');

const DATE = '\\d{4}-\\d{2}-\\d{2}';
const HANDOFF_LINE_RE = /^(?:-\s+)?HANDOFF(?=[\s:]|$)\s*(.*)$/;
const DATED_LINE_RE = new RegExp('^(?:-\\s+)?(' + DATE + ')(?=[\\s:]|$)');
const GOTCHAS_LINE_RE = /^(?:-\s+)?gotchas\s*:/i;
const PLACEHOLDER_RE = /^\s*(?:-\s+)?\(none yet\)\s*$/i;
const HEADING_RE = /^\s*#+(\s|$)/;
const HANDOFF_HEADING_RE = /^\s*#+\s+handoffs?\b/i;

const AGENTS_STATUS_TEXT = [
  '5. Land the branch: run `rmt land` and follow it. Record the task as done only once its merge is on the base branch: tick the box in PLAN.md',
  '   and add a dated one-sentence line with `rmt status add "<sentence>"`. `rmt land` retires the task\'s handoff; a newer handoff or land archives older untagged handoffs of sessions that are no longer live (`rmt handoff --restore <name>` brings one back).',
  '   Never write done, merged or landed for work that is not on the base branch yet.',
  '6. When the picked tasks are done, report and wait. Before ending a session or switching topics, run `rmt handoff "<summary>"` while work stays open,',
  '   or `rmt handoff --done "<summary>"` when it is finished (add `--takes-over <name>` when continuing another session\'s handoff), and end.',
  '   rmt writes STATUS.md, keeps it within its caps and moves older lines to the archive. Edit STATUS.md by hand only for line 1 and the `- Gotchas:` line.',
].join('\n');

function parseHandoffRest(rest) {
  let m = new RegExp('^(' + DATE + ')(?:\\s+~?\\d{1,2}:\\d{2})?\\s*\\(([^)]*)\\)\\s*:').exec(rest);
  if (m) {
    const who = m[2].split(',')[0].trim();
    if (who) return { who, date: m[1], key: who };
    return { date: m[1], key: 'date:' + m[1] + ' (' + m[2].trim() + ')' };
  }
  m = new RegExp('^(' + DATE + ')(?:\\s*\\[([^\\]:]+)\\])?\\s*:').exec(rest);
  if (m) {
    const h = { date: m[1], key: 'date:' + m[1] };
    if (m[2]) h.tag = m[2];
    return h;
  }
  m = new RegExp('^([^\\s:]+)\\s+(' + DATE + ')(?:\\s*\\[([^\\]:]+)\\])?\\s*:').exec(rest);
  if (m) {
    const h = { who: m[1], date: m[2], key: m[1] };
    if (m[3]) h.tag = m[3];
    return h;
  }
  m = /^([^\s:]+)\s*:/.exec(rest);
  if (m) return { who: m[1], key: m[1] };
  const h = { key: 'raw:' + rest };
  const d = new RegExp('^(' + DATE + ')').exec(rest);
  if (d) h.date = d[1];
  return h;
}

function isEntryLine(line) {
  return HANDOFF_LINE_RE.test(line) || DATED_LINE_RE.test(line) || GOTCHAS_LINE_RE.test(line);
}

function parse(text) {
  const raw = String(text).split(/\r?\n/);
  if (raw.length && raw[raw.length - 1] === '') raw.pop();
  let line1 = 'IN_PROGRESS';
  let start = 0;
  if (raw.length) {
    if (!raw[0].trim()) start = 1;
    else if (!isEntryLine(raw[0])) {
      line1 = raw[0];
      start = 1;
    }
  }
  const items = [];
  const byWho = new Map();
  let pointer = null;
  const push = (item) => {
    items.push(item);
    pointer = item;
    return item;
  };
  for (let i = start; i < raw.length; i++) {
    const line = raw[i];
    if (PLACEHOLDER_RE.test(line)) continue;
    if (line.trim() === '' || HEADING_RE.test(line)) {
      items.push({ kind: 'structural', lines: [line], key: line.trim() });
      pointer = null;
      continue;
    }
    if (/^\s/.test(line)) {
      if (pointer) pointer.lines.push(line);
      else push({ kind: 'unknown', lines: [line], key: line.trim() });
      continue;
    }
    if (GOTCHAS_LINE_RE.test(line)) {
      push({ kind: 'gotchas', lines: [line], key: line.trim() });
      continue;
    }
    const d = DATED_LINE_RE.exec(line);
    if (d) {
      push({ kind: 'dated', lines: [line], date: d[1], key: d[1] });
      continue;
    }
    const hm = HANDOFF_LINE_RE.exec(line);
    if (hm) {
      const h = parseHandoffRest(hm[1].trim());
      let target = null;
      if (h.who) target = byWho.get(h.key) || null;
      else if (pointer && pointer.kind === 'handoff' && !pointer.who && pointer.key === h.key) target = pointer;
      if (target) {
        target.lines.push(line);
        if (h.date && (!target.date || h.date > target.date)) target.date = h.date;
        if (h.tag && !target.tag) target.tag = h.tag;
        pointer = target;
      } else {
        const item = { kind: 'handoff', lines: [line], key: h.key };
        if (h.who) item.who = h.who;
        if (h.date) item.date = h.date;
        if (h.tag) item.tag = h.tag;
        push(item);
        if (h.who) byWho.set(h.key, item);
      }
      continue;
    }
    push({ kind: 'unknown', lines: [line], key: line.trim() });
  }
  return { line1, items };
}

function outLines(item) {
  return item.lines.map((l) => {
    if (/^\s/.test(l)) return l;
    if (item.kind === 'handoff') return l.replace(/^-\s+/, '');
    if (item.kind === 'dated' && !/^-\s/.test(l)) return '- ' + l;
    return l;
  });
}

function handoffItems(model) {
  const hs = [];
  model.items.forEach((item, pos) => {
    if (item.kind === 'handoff') hs.push({ item, pos, eff: '' });
  });
  let below = '';
  for (let i = hs.length - 1; i >= 0; i--) {
    if (hs[i].item.date) below = hs[i].item.date;
    hs[i].eff = below;
  }
  hs.sort((a, b) => (a.eff < b.eff ? 1 : a.eff > b.eff ? -1 : a.pos - b.pos));
  return hs.map((h) => h.item);
}

function serialize(model) {
  const rest = model.items.filter((i) => i.kind !== 'handoff');
  const dated = rest.filter((i) => i.kind === 'dated');
  const firstDated = rest.findIndex((i) => i.kind === 'dated');
  const seq = [];
  rest.forEach((item, idx) => {
    if (item.kind !== 'dated') seq.push(item);
    else if (idx === firstDated) seq.push(...dated);
  });
  const heading = seq.findIndex((i) => i.kind === 'structural' && HANDOFF_HEADING_RE.test(i.lines[0]));
  seq.splice(heading >= 0 ? heading + 1 : 0, 0, ...handoffItems(model));
  const out = [model.line1];
  for (const item of seq) out.push(...outLines(item));
  return out.join('\n') + '\n';
}

function datedDirection(model) {
  const dates = model.items.filter((i) => i.kind === 'dated').map((i) => i.date);
  let asc = 0;
  let desc = 0;
  for (let i = 1; i < dates.length; i++) {
    if (dates[i] > dates[i - 1]) asc++;
    else if (dates[i] < dates[i - 1]) desc++;
  }
  return asc > desc ? 'oldest' : 'newest';
}

function normalizeHandoffLine(who, date, tag, text) {
  return 'HANDOFF ' + who + ' ' + date + (tag ? ' [' + tag + ']' : '') + ': ' + text;
}

function removeItems(model, items) {
  const set = new Set(items);
  model.items = model.items.filter((i) => !set.has(i));
}

function addHandoff(model, { who, date, tag, lines }) {
  const old = model.items.filter((i) => i.kind === 'handoff' && i.key === who);
  const replaced = [];
  for (const item of old) replaced.push(...item.lines);
  removeItems(model, old);
  const item = {
    kind: 'handoff',
    lines: lines.map((l) => normalizeHandoffLine(who, date, tag, l)),
    who,
    date,
    key: who,
  };
  if (tag) item.tag = tag;
  model.items.unshift(item);
  return replaced;
}

function addDated(model, date, text) {
  const item = { kind: 'dated', lines: ['- ' + date + ': ' + text], date, key: date };
  const idx = [];
  model.items.forEach((it, i) => {
    if (it.kind === 'dated') idx.push(i);
  });
  let at;
  if (!idx.length) {
    const g = model.items.findIndex((i) => i.kind === 'gotchas');
    at = g >= 0 ? g : model.items.length;
  } else if (datedDirection(model) === 'oldest') {
    at = idx[idx.length - 1] + 1;
  } else {
    at = idx[0];
  }
  model.items.splice(at, 0, item);
}

function retire(model, pred) {
  const gone = model.items.filter((i) => i.kind === 'handoff' && pred(i));
  removeItems(model, gone);
  const lines = [];
  for (const item of gone) lines.push(...item.lines);
  return lines;
}

function limit(n) {
  return Number.isInteger(n) && n >= 0 ? n : Infinity;
}

function applyCaps(model, caps) {
  const maxHandoffs = limit(caps && caps.maxHandoffs);
  const maxDated = limit(caps && caps.maxDated);
  const moved = [];
  const sorted = handoffItems(model);
  const dropHandoffs = sorted.length > maxHandoffs ? sorted.slice(maxHandoffs).reverse() : [];
  for (const item of dropHandoffs) moved.push(...item.lines);
  const dir = datedDirection(model);
  const dated = [];
  model.items.forEach((item, pos) => {
    if (item.kind === 'dated') dated.push({ item, pos });
  });
  dated.sort((a, b) => {
    if (a.item.date !== b.item.date) return a.item.date < b.item.date ? -1 : 1;
    return dir === 'oldest' ? a.pos - b.pos : b.pos - a.pos;
  });
  const dropDated = dated.length > maxDated ? dated.slice(0, dated.length - maxDated).map((d) => d.item) : [];
  for (const item of dropDated) moved.push(...item.lines);
  removeItems(model, [...dropHandoffs, ...dropDated]);
  return moved;
}

function tidy(model, caps) {
  const moved = applyCaps(model, caps);
  const unknown = model.items.filter((i) => i.kind === 'unknown');
  for (const item of unknown) moved.push(...item.lines);
  removeItems(model, unknown);
  return moved;
}

function findings(model, caps) {
  const maxHandoffs = limit(caps && caps.maxHandoffs);
  const maxDated = limit(caps && caps.maxDated);
  const out = [];
  const handoffs = model.items.filter((i) => i.kind === 'handoff');
  const dated = model.items.filter((i) => i.kind === 'dated');
  if (handoffs.length > maxHandoffs) out.push(handoffs.length - maxHandoffs + ' handoffs over the cap of ' + maxHandoffs);
  if (dated.length > maxDated) out.push(dated.length - maxDated + ' dated lines over the cap of ' + maxDated);
  let legacy = 0;
  for (const item of handoffs) {
    for (const l of item.lines) {
      if (/^-\s+/.test(l)) legacy++;
    }
  }
  if (legacy) out.push(legacy + ' legacy handoff lines');
  let unknown = 0;
  for (const item of model.items) {
    if (item.kind === 'unknown') unknown += item.lines.length;
  }
  if (unknown) out.push(unknown + ' unknown lines');
  if (!out.length) {
    const asIs = [model.line1];
    for (const item of model.items) asIs.push(...outLines(item));
    const bare = dated.some((i) => !/^-\s/.test(i.lines[0]));
    if (bare || asIs.join('\n') + '\n' !== serialize(model)) out.push('not in canonical shape');
  }
  return out;
}

function caps(config) {
  const s = (config && config.state) || {};
  const pos = (n, d) => (Number.isInteger(n) && n > 0 ? n : d);
  return { maxHandoffs: pos(s.maxHandoffs, 5), maxDated: pos(s.maxDated, 30) };
}

function readModel(root, config) {
  const p = path.join(root, config.state.status);
  if (!fs.existsSync(p)) return null;
  return parse(fs.readFileSync(p, 'utf8'));
}

function isGitIgnored(repoRoot, relPath) {
  const tracked = spawnSync('git', ['-C', repoRoot, 'ls-files', '--error-unmatch', '--', relPath], { stdio: 'ignore' });
  if (tracked.status === 0) return false;
  return spawnSync('git', ['-C', repoRoot, 'check-ignore', '-q', '--', relPath], { stdio: 'ignore' }).status === 0;
}

function canWriteMainRoot(mainRoot, config, paths) {
  try {
    if (branch(mainRoot) !== config.git.base) return false;
    const mh = git(mainRoot, ['rev-parse', '--git-path', 'MERGE_HEAD']);
    if (fs.existsSync(path.resolve(mainRoot, mh))) return false;
  } catch (e) {
    return false;
  }
  const protectedBranches = config.git.protected || [];
  if (!protectedBranches.includes(config.git.base)) return true;
  const allow = config.git.allowOnProtected || [];
  return paths.every((p) => isGitIgnored(mainRoot, p) || allow.some((g) => match(g, p.replace(/\\/g, '/'))));
}

function appendArchive(archivePath, lines) {
  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  if (!fs.existsSync(archivePath)) {
    fs.writeFileSync(archivePath, '# Status archive\n\n' + lines.join('\n') + '\n');
    return;
  }
  const cur = fs.readFileSync(archivePath, 'utf8');
  const sep = cur === '' || cur.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(archivePath, cur + sep + lines.join('\n') + '\n');
}

function targetRootFor(cwd, config, noCommit, rel) {
  const mainRoot = path.dirname(commonDir(cwd));
  const checkoutRoot = topLevel(cwd);
  const statusRel = rel || config.state.status;
  if (checkoutRoot === mainRoot) return mainRoot;
  if (
    isGitIgnored(mainRoot, statusRel) &&
    (fs.existsSync(path.join(mainRoot, statusRel)) || !fs.existsSync(path.join(checkoutRoot, statusRel)))
  ) {
    return mainRoot;
  }
  if (!noCommit && canWriteMainRoot(mainRoot, config, [statusRel])) return mainRoot;
  return checkoutRoot;
}

async function writeStatus({ cwd, config, who, mutate, commitMessage, noCommit, lockWait }) {
  const mainRoot = path.dirname(commonDir(cwd));
  const statusRel = config.state.status;
  const archiveRel = config.state.archive;
  const targetRoot = targetRootFor(cwd, config, noCommit);

  let cDir = null;
  try {
    cDir = coord.coordDir(mainRoot);
  } catch (e) {}
  const coordEnv = { ...process.env, COORD_WHO: who };
  let locked = false;
  if (cDir && fs.existsSync(cDir)) {
    const rc = await coord.run(['wait', 'status-md', 'handoff', String(lockWait === undefined ? 60 : lockWait)], { cwd: mainRoot, env: coordEnv, quiet: true });
    if (rc !== 0) return { code: 2, note: '', moved: [], skipped: 'lock' };
    locked = true;
  }

  let note = '';
  let moved = [];
  try {
    const model = readModel(targetRoot, config) || parse('');
    const res = mutate(model, { targetRoot }) || {};
    moved = [...(res.moved || []), ...applyCaps(model, caps(config))];
    const statusPath = path.join(targetRoot, statusRel);
    let archiveUpdated = false;
    if (res.archiveText === undefined && moved.length > 0) {
      appendArchive(path.join(targetRoot, archiveRel), moved);
      archiveUpdated = true;
    }
    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    fs.writeFileSync(statusPath, serialize(model));
    if (res.archiveText !== undefined) {
      fs.writeFileSync(path.join(targetRoot, archiveRel), res.archiveText);
      archiveUpdated = true;
      if (moved.length > 0) appendArchive(path.join(targetRoot, archiveRel), moved);
    }

    if (noCommit) {
      note = '(commit skipped: --no-commit)';
    } else if (isGitIgnored(targetRoot, statusRel)) {
      note = '(status file is git-ignored; commit skipped)';
    } else {
      const curBr = branch(targetRoot);
      const paths = [statusRel];
      if (archiveUpdated && !isGitIgnored(targetRoot, archiveRel)) paths.push(archiveRel);
      const protectedBranches = config.git.protected || [];
      const allow = config.git.allowOnProtected || [];
      const allowedAll = paths.every((p) => allow.some((g) => match(g, p.replace(/\\/g, '/'))));
      if (protectedBranches.includes(curBr) && !allowedAll) {
        note = '(on protected branch ' + curBr + ' and not in git.allowOnProtected; commit skipped)';
      } else {
        git(targetRoot, ['add', '--', ...paths]);
        const diff = spawnSync('git', ['-C', targetRoot, 'diff', '--cached', '--quiet', '--', ...paths], { stdio: 'ignore' });
        if (diff.status === 0) {
          note = '(no changes to commit)';
        } else {
          git(targetRoot, ['commit', '-m', commitMessage, '--', ...paths]);
          note = 'committed ' + commitMessage;
        }
      }
    }
  } finally {
    if (locked) await coord.run(['release', 'status-md'], { cwd: mainRoot, env: coordEnv, quiet: true });
  }
  return { code: 0, note, moved };
}

module.exports = {
  parse,
  serialize,
  handoffItems,
  addHandoff,
  addDated,
  retire,
  applyCaps,
  tidy,
  findings,
  normalizeHandoffLine,
  caps,
  readModel,
  writeStatus,
  targetRootFor,
  canWriteMainRoot,
  isGitIgnored,
  AGENTS_STATUS_TEXT,
};
