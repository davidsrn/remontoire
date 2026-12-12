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
    m = /^T\d+$/i.exec(tokens[i + 1] || '');
    return { id: tok, sub: m ? m[0] : null };
  }
  return null;
}

function taskKey(branchName) {
  return parseTaskRef(branchName);
}

function findLine(text, key) {
  const lines = text.split(/\r?\n/);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const lead = '^(?:\\[(?:low|medium|high)\\]\\s*)?[*`]*';
  const idRe = new RegExp(lead + esc(key.id) + '(?![\\w.])', 'i');
  let top = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = BOX.exec(lines[i]);
    if (m && idRe.test(m[3])) {
      top = i;
      break;
    }
  }
  if (top < 0) return null;
  const topM = BOX.exec(lines[top]);
  if (!key.sub) return { ticked: topM[2] !== ' ', text: topM[3] };
  const subRe = new RegExp(lead + esc(key.sub) + '(?![\\w.])', 'i');
  for (let i = top + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (/^\s*/.exec(lines[i])[0].length <= topM[1].length) break;
    const m = BOX.exec(lines[i]);
    if (m && subRe.test(m[3])) return { ticked: m[2] !== ' ', text: key.id + ' ' + m[3] };
  }
  return null;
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

function planReminder(mainRoot, config, branchName) {
  const key = taskKey(branchName);
  if (!key) return null;
  const base = config.git.base;
  const plan = config.state.plan;
  let missing = null;
  const ignored = require('./statusfile').isGitIgnored(mainRoot, plan);
  for (const ref of ignored ? [null] : [base, 'origin/' + base]) {
    let text;
    try {
      text = ignored ? fs.readFileSync(path.join(mainRoot, plan), 'utf8') : git(mainRoot, ['show', ref + ':' + plan]);
    } catch (e) {
      continue;
    }
    const f = findLine(text, key);
    if (!f) continue;
    if (f.ticked) return null;
    missing = missing || f;
  }
  if (!missing) return null;
  const line = missing.text.length > 120 ? missing.text.slice(0, 120) : missing.text;
  if (ignored) return 'PLAN TICK MISSING: ' + plan + ' (not tracked) still has "' + line + '" unticked for merged branch ' + branchName + '. Tick it (- [x]) in place in the main checkout now.';
  return 'PLAN TICK MISSING: ' + plan + ' on ' + base + ' still has "' + line + '" unticked for merged branch ' + branchName + '. Tick it (- [x]) in a docs commit on ' + base + ' now.';
}

module.exports = { parseTaskRef, findLine, slugifyTask, lockNameFor, canonTaskId, planReminder };
