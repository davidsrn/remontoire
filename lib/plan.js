const { git } = require('./git');

const BOX = /^(\s*)[-*]\s+\[( |x|X)\]\s+(.*\S)\s*$/;

function taskKey(branchName) {
  const tokens = String(branchName).split('/').pop().split(/[-_]/);
  for (let i = 0; i < tokens.length; i++) {
    let m = /^task(\d+)$/i.exec(tokens[i]);
    if (m) return { id: 'Task ' + m[1], sub: null };
    if (/^task$/i.test(tokens[i]) && /^\d+$/.test(tokens[i + 1] || '')) return { id: 'Task ' + tokens[i + 1], sub: null };
    if (/^[A-Za-z]+\d+(\.\d+)*$/.test(tokens[i])) {
      m = /^T\d+$/i.exec(tokens[i + 1] || '');
      return { id: tokens[i], sub: m ? m[0] : null };
    }
  }
  return null;
}

function findLine(text, key) {
  const lines = text.split(/\r?\n/);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const idRe = new RegExp('(^|[^\\w.])' + esc(key.id) + '($|[^\\w.])', 'i');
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
  const subRe = new RegExp('^' + key.sub + '(?![\\w.])', 'i');
  for (let i = top + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (/^\s*/.exec(lines[i])[0].length <= topM[1].length) break;
    const m = BOX.exec(lines[i]);
    if (m && subRe.test(m[3])) return { ticked: m[2] !== ' ', text: key.id + ' ' + m[3] };
  }
  return null;
}

function planReminder(mainRoot, config, branchName) {
  const key = taskKey(branchName);
  if (!key) return null;
  const base = config.git.base;
  const plan = config.state.plan;
  let missing = null;
  for (const ref of [base, 'origin/' + base]) {
    let text;
    try {
      text = git(mainRoot, ['show', ref + ':' + plan]);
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
  return 'PLAN TICK MISSING: ' + plan + ' on ' + base + ' still has "' + line + '" unticked for merged branch ' + branchName + '. Tick it (- [x]) in a docs commit on ' + base + ' now.';
}

module.exports = { planReminder };
