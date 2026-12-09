const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { historyFor } = require('./history');
const { render, renderContext, templateFiles, renderHash, DATA_FILES, plan, TEMPLATES } = require('./init');
const { rebuildAnswers } = require('./upgrade-answers');
const { DEFAULTS } = require('./config');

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

function planUpgrade(root) {
  const configPath = ['.remontoire.json', '.claude/remontoire.json'].find((f) => fs.existsSync(path.join(root, f)));
  if (!configPath) throw new Error('not initialised: run /workflow-init first');
  const rawConfig = JSON.parse(fs.readFileSync(path.join(root, configPath), 'utf8'));
  const { base, next, inferred, ambiguous } = rebuildAnswers(root, rawConfig);
  const initPlan = plan(root, next);
  const answers = { base, next };
  const version = rawConfig && rawConfig.state && rawConfig.state.templates ? rawConfig.state.templates.version : null;
  const result = { version, answers, inferred, ambiguous, files: [], initPlan };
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

module.exports = { pickBase, mergeFile, planUpgrade };
