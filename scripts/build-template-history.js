const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TEMPLATES = 'skills/workflow-init/templates';
const OUT = path.join(ROOT, 'lib', 'template-history.json');

const lf = (s) => s.replace(/\r\n/g, '\n');
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out;
}

function commitsFor(file) {
  const raw = git(['log', '--follow', '-m', '--name-only', '--format=@@%H%x09%ad', '--date=short', '--', `${TEMPLATES}/${file}`]);
  const commits = [];
  for (const block of raw.split('@@').slice(1)) {
    const [head, ...rest] = block.split('\n');
    const [commit, date] = head.split('\t');
    const histPath = rest.map((l) => l.trim()).find(Boolean);
    if (histPath) commits.push({ commit, date, histPath });
  }
  return commits.reverse();
}

function build() {
  const base = path.join(ROOT, TEMPLATES);
  const files = walk(base).sort();
  const out = {};
  for (const file of files) {
    const seen = new Set();
    const entries = [];
    for (const { commit, date, histPath } of commitsFor(file)) {
      let content;
      try {
        content = lf(git(['show', `${commit}:${histPath}`]));
      } catch {
        continue;
      }
      if (seen.has(content)) continue;
      seen.add(content);
      entries.push({ commit, date, content });
    }
    const current = lf(fs.readFileSync(path.join(base, file), 'utf8'));
    if (!seen.has(current)) {
      entries.push({ commit: 'worktree', date: new Date().toISOString().slice(0, 10), content: current });
    } else if (entries[entries.length - 1].content !== current) {
      const i = entries.findIndex((e) => e.content === current);
      entries.push(...entries.splice(i, 1));
    }
    out[file] = entries;
  }
  return out;
}

fs.writeFileSync(OUT, JSON.stringify(build(), null, 2) + '\n');
