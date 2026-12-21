const fs = require('fs');
const path = require('path');
const { git } = require('./git');

const BOX = /^(\s*)[-*]\s+\[( |x|X)\]\s+(.*\S)\s*$/;

function parseTaskRef(idOrBranch) {
  let raw = String(idOrBranch || '').trim();
  const hasWs = /\s/.test(raw);
  if (!hasWs && raw.includes('/')) raw = raw.split('/').pop();
  if (hasWs) raw = raw.replace(/^\[(?:low|medium|high)\]\s*/i, '');
  const tokens = raw
    .split(/[\s\-_:]+/)
    .map((t) => t.replace(/^[*"'`]+|[*"'`]+$/g, ''))
    .filter(Boolean);
  let i = 0;
  if (!hasWs && /^(?:feat|feature|fix|bugfix|hotfix|chore|docs|refactor|test|work)$/i.test(tokens[0] || '') && tokens.length > 1) i = 1;
  const tok = tokens[i] || '';
  let m = /^task(\d+)$/i.exec(tok);
  if (m) return { id: 'Task ' + m[1], sub: null };
  if (/^task$/i.test(tok) && /^\d+$/.test(tokens[i + 1] || '')) return { id: 'Task ' + tokens[i + 1], sub: null };
  if (/^[A-Za-z]+\d+(\.\d+)*$/.test(tok)) {
    const next = tokens[i + 1] || '';
    return { id: tok, sub: isSubId(next) ? next : null };
  }
  return null;
}

function taskKey(branchName) {
  return parseTaskRef(branchName);
}

function isSubId(s) {
  return /^T\d+$/i.test(s) || /^T\d+(?:\.\d+)*(?:[a-z]\d*)?$/.test(s);
}

function findLines(text, key, firstOnly) {
  const lines = text.split(/\r?\n/);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const lead = '^(?:\\[(?:low|medium|high)\\]\\s*)?[*`]*';
  const idRe = new RegExp(lead + esc(key.id) + '(?![\\w.])', 'i');
  const leadId = new RegExp(lead + '(T\\d+(?:\\.\\d+)*[A-Za-z]?\\d*)(?![\\w.])', 'i');
  const subRe = key.sub ? new RegExp(lead + esc(key.sub) + '(?![\\w.])', 'i') : null;
  const indentOf = (l) => /^\s*/.exec(l)[0].length;
  const strict = isSubId(key.id);
  const openBoxes = (from, to, minIndent) => {
    const out = [];
    for (let i = from; i < to; i++) {
      const m = BOX.exec(lines[i]);
      if (m && m[2] === ' ' && m[1].length >= minIndent) out.push({ text: m[3], line: i });
    }
    return out;
  };
  const split = (boxes) => ({ open: boxes.map((b) => b.text), openAt: boxes.map((b) => b.line) });
  const resolve = (top) => {
    const topM = BOX.exec(lines[top]);
    const sectionEnd = () => {
      let i = top + 1;
      for (; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        const ind = indentOf(lines[i]);
        if (ind > topM[1].length) continue;
        const m = BOX.exec(lines[i]);
        if (strict || !m || ind < topM[1].length) break;
        const lm = leadId.exec(m[3]);
        if (!lm || !isSubId(lm[1])) break;
      }
      return i;
    };
    if (!key.sub) return { line: top, ticked: topM[2] !== ' ', text: topM[3], ...split(openBoxes(top + 1, sectionEnd(), 0)) };
    const end = sectionEnd();
    for (let i = top + 1; i < end; i++) {
      const m = BOX.exec(lines[i]);
      if (!m || !subRe.test(m[3])) continue;
      let stop = i + 1;
      while (stop < end && (!lines[stop].trim() || indentOf(lines[stop]) > m[1].length)) stop++;
      return { line: i, ticked: m[2] !== ' ', text: key.id + ' ' + m[3], ...split(openBoxes(i + 1, stop, m[1].length + 1)) };
    }
    return null;
  };
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = BOX.exec(lines[i]);
    if (!m || !idRe.test(m[3])) continue;
    const r = resolve(i);
    if (r) out.push(r);
    if (firstOnly) break;
  }
  return out;
}

function findLine(text, key) {
  const hit = findLines(text, key, true)[0];
  if (!hit) return null;
  const { line, openAt, ...rest } = hit;
  return rest;
}

function canonTaskId(ref) {
  if (/^Task \d+$/i.test(ref.id)) return 'Task ' + ref.id.split(/\s+/)[1];
  return ref.sub ? ref.id + '-' + ref.sub : ref.id;
}

function lockNameFor(ref) {
  if (/^Task \d+$/i.test(ref.id)) return 'task-' + ref.id.split(/\s+/)[1];
  return 'task-' + (ref.sub ? ref.id + '-' + ref.sub : ref.id);
}

function slugifyTask(ref, lineText) {
  const isTaskNum = /^Task \d+$/i.test(ref.id);
  const idPart = isTaskNum ? 'task-' + ref.id.split(/\s+/)[1] : ref.sub ? ref.id + '-' + ref.sub : ref.id;
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let rest = String(lineText || '');
  rest = rest.replace(new RegExp('^\\s*\\**' + escRe(ref.id) + '\\**\\s*[:\\-]?\\s*', 'i'), '');
  if (ref.sub) rest = rest.replace(new RegExp('^\\**' + escRe(ref.sub) + '\\**\\s*[:\\-]?\\s*', 'i'), '');
  rest = rest.replace(/^\([^)]*\)\s*/, '');
  rest = rest.replace(/\[(low|medium|high)\]/gi, ' ');
  rest = rest.replace(/\(`[^`]+`\)\s*$/, '').replace(/;\s*gate\s+`[^`]+`\s*$/i, '');
  rest = rest.replace(/`/g, ' ');
  const words = rest.toLowerCase().match(/[a-z0-9]+/g) || [];
  if (!words.length) return idPart.slice(0, 56);
  return (idPart + '-' + words.slice(0, 4).join('-')).slice(0, 56).replace(/-+$/, '');
}

function readPlan(mainRoot, config) {
  const base = config.git.base;
  const plan = config.state.plan;
  const ignored = require('./statusfile').isGitIgnored(mainRoot, plan);
  const texts = [];
  for (const ref of ignored ? [null] : [base, 'origin/' + base]) {
    try {
      texts.push(ignored ? fs.readFileSync(path.join(mainRoot, plan), 'utf8') : git(mainRoot, ['show', ref + ':' + plan]));
    } catch (e) {
      continue;
    }
  }
  return { where: ignored ? plan + ' (not tracked)' : plan + ' on ' + base, ignored, texts };
}

function waitingFor(text) {
  const paren = /\(\s*(merged(?:[^()]|\([^()]*\))*)\)/gi;
  let m;
  while ((m = paren.exec(String(text || '')))) {
    const o = /;\s*open:\s*([\s\S]*)$/.exec(m[1]);
    if (o && o[1].trim()) return o[1].trim();
  }
  return null;
}

function planCheck(texts, branchName) {
  const key = taskKey(branchName);
  if (!key) return null;
  let plain = null;
  let open = null;
  let waiting = null;
  // M1-t21-assets: a lowercase t21 after an uppercase id is a slug word unless the plan has that subtask.
  const slugWord = /^t/.test(key.sub || '') && /^[A-Z]/.test(key.id);
  for (const text of texts) {
    let used = key;
    let f = findLine(text, key);
    if (!f && slugWord) {
      used = { id: key.id, sub: null };
      f = findLine(text, used);
    }
    if (!f) continue;
    if (f.ticked) return null;
    const left = waitingFor(f.text);
    const hit = { key: used, text: f.text, open: f.open, left };
    if (left) waiting = waiting || { kind: 'waiting', ...hit };
    else if (f.open.length) open = open || { kind: 'open', ...hit };
    else plain = plain || { kind: 'tick', ...hit };
  }
  if (waiting) return waiting;
  if (plain) return plain;
  if (open) return open;
  if (key.sub && !slugWord && texts.length) return { kind: 'missing', key, text: null, open: [], left: null };
  return null;
}

function planReminder(mainRoot, config, branchName) {
  if (!taskKey(branchName)) return null;
  const { where, ignored, texts } = readPlan(mainRoot, config);
  const c = planCheck(texts, branchName);
  if (!c || c.kind === 'waiting') return null;
  const base = config.git.base;
  const plan = config.state.plan;
  const plain = c.kind === 'tick' ? c : null;
  const open = c.kind === 'open' ? c : null;
  const key = c.key;
  const cut = (s, n) => (s.length > n ? s.slice(0, n) : s);
  if (plain) {
    const line = cut(plain.text, 120);
    if (ignored) return 'PLAN TICK MISSING: ' + plan + ' (not tracked) still has "' + line + '" unticked for merged branch ' + branchName + '. Run `rmt plan tick ' + canonTaskId(key) + '` now.';
    return 'PLAN TICK MISSING: ' + plan + ' on ' + base + ' still has "' + line + '" unticked for merged branch ' + branchName + '. Run `rmt plan tick ' + canonTaskId(key) + '` on ' + base + ' now.';
  }
  if (open) {
    const names = open.open.slice(0, 3).map((s) => cut(s, 40));
    const list = names.join('; ') + (open.open.length > 3 ? '; ...' : '');
    const n = open.open.length;
    return 'PLAN OPEN: ' + where + ': "' + cut(open.text, 120) + '" still has ' + n + ' open subtask' + (n === 1 ? '' : 's') + ' (' + list + ') after merged branch ' + branchName + '. Leave it unticked until they are done.';
  }
  if (c.kind === 'missing') return 'PLAN LINE MISSING: ' + where + ' has no line for ' + key.id + ' ' + key.sub + ' (merged branch ' + branchName + '). Add one or fix the id; do not tick ' + key.id + ' for it.';
  return null;
}

function main(argv) {
  return require('./plan-tick').main(argv);
}

module.exports = { BOX, main, parseTaskRef, findLine, findLines, slugifyTask, lockNameFor, canonTaskId, planReminder, readPlan, planCheck, waitingFor };
