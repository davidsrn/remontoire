const fs = require('fs');
const path = require('path');
const { topLevel } = require('./git');
const { CONFIG_VERSION } = require('./config');

const TEMPLATES = path.join(__dirname, '..', 'skills', 'workflow-init', 'templates');
const DOCS_ALLOW = ['**/*.md', 'docs/**', '.remontoire.json', '.claude/**', '.agents/**', '.gitignore'];
const IGNORE_LINES = ['worktrees/', '.coord/'];
const VALID_HOSTS = ['claude', 'antigravity', 'both'];

function hostOf(answers) {
  return VALID_HOSTS.includes(answers.host) ? answers.host : 'both';
}

function render(template, answers) {
  const kept = template.replace(/\{\{#if (\w+)\}\}\n?([\s\S]*?)\{\{\/if\}\}\n?/g, (m, key, body) => (answers[key] ? body : ''));
  return kept.replace(/\{\{(\w+)\}\}/g, (m, key) => (answers[key] === undefined ? '' : String(answers[key])));
}

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out;
}

function templateFiles(answers) {
  const host = hostOf(answers);
  return walk(TEMPLATES).filter((f) => {
    if (!answers.ci && f === '.github/workflows/ci.yml') return false;
    if (!answers.reReviewer && (f === '.claude/agents/re-reviewer.md' || f === '.agents/agents/re-reviewer.md')) return false;
    if (host === 'antigravity' && (f === 'CLAUDE.md' || f.startsWith('.claude/'))) return false;
    if (host === 'claude' && f.startsWith('.agents/')) return false;
    return true;
  });
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (e) {
    return null;
  }
}

// POSIX single quotes: Claude Code runs the status line through a POSIX-ish shell
// (Git Bash on Windows), so the wrapped command reaches rmt as ONE argument.
function shQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function wrapCommand(existing) {
  return 'rmt statusline -- ' + shQuote(existing);
}

function statusLineCommand(answers) {
  if (answers.statusLine === 'set') return 'rmt statusline';
  if (answers.statusLine === 'wrap') {
    const existing = typeof answers.statusLineExisting === 'string' ? answers.statusLineExisting.trim() : '';
    return existing ? wrapCommand(existing) : 'rmt statusline';
  }
  return null;
}

function existingStatusLine(root) {
  const s = readJson(path.join(root, '.claude', 'settings.json'));
  if (!s || !s.statusLine) return null;
  return typeof s.statusLine === 'string' ? s.statusLine : s.statusLine.command || JSON.stringify(s.statusLine);
}

function mergedSettings(root, answers = {}) {
  const s = readJson(path.join(root, '.claude', 'settings.json'));
  if (s === null) return null;
  const perms = s.permissions && typeof s.permissions === 'object' ? s.permissions : {};
  const allow = Array.isArray(perms.allow) ? perms.allow.slice() : [];
  if (!allow.includes('Bash(rmt:*)')) allow.push('Bash(rmt:*)');
  const out = { ...s, permissions: { ...perms, allow } };
  const cmd = statusLineCommand(answers);
  if (cmd && !s.statusLine) out.statusLine = { type: 'command', command: cmd };
  return out;
}

function plan(root, answers) {
  const host = hostOf(answers);
  const create = [];
  const conflicts = [];
  for (const f of templateFiles(answers)) (fs.existsSync(path.join(root, f)) ? conflicts : create).push(f);
  if (fs.existsSync(path.join(root, '.remontoire.json'))) conflicts.push('.remontoire.json');
  if (fs.existsSync(path.join(root, '.claude', 'remontoire.json'))) conflicts.push('.claude/remontoire.json');
  let settingsMerge = null;
  if (host !== 'antigravity') {
    settingsMerge = mergedSettings(root, answers);
    if (settingsMerge === null) conflicts.push('.claude/settings.json');
  }
  let statusLineKept = null;
  if (host !== 'antigravity' && statusLineCommand(answers)) statusLineKept = existingStatusLine(root);
  return { create, conflicts, settingsMerge, statusLineKept };
}

function configFor(answers) {
  const host = hostOf(answers);
  const docs = answers.docsOnProtected || answers.mode === 'local';
  const usage = {};
  if (answers.sessionUsd !== undefined) usage.sessionUsd = answers.sessionUsd;
  if (answers.sessionPct !== undefined) usage.sessionPct = answers.sessionPct;
  return {
    version: CONFIG_VERSION,
    host,
    git: {
      mode: answers.mode,
      base: answers.base,
      protected: Array.isArray(answers.protected) ? answers.protected : answers.mode === 'gitflow' && answers.base !== 'main' ? [answers.base, 'main'] : [answers.base],
      allowOnProtected: docs ? DOCS_ALLOW : [],
      merge: answers.merge,
    },
    ...(Object.keys(usage).length ? { usage } : {}),
    ...(answers.multiRepo !== undefined ? { coord: { multiRepo: answers.multiRepo } } : {}),
    models: {
      low: answers.lowModel || 'haiku',
      medium: answers.workerModel || 'sonnet',
      high: answers.plannerModel || 'opus',
      forceEffort: '',
      ...(answers.agyHigh ? { antigravity: { low: answers.agyLow, medium: answers.agyMedium, high: answers.agyHigh } } : {}),
    },
  };
}

function apply(root, answers) {
  const p = plan(root, answers);
  for (const f of p.create) {
    const dest = path.join(root, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, render(fs.readFileSync(path.join(TEMPLATES, f), 'utf8'), answers));
  }
  if (p.settingsMerge !== null) {
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), JSON.stringify(p.settingsMerge, null, 2) + '\n');
  }
  if (!p.conflicts.includes('.remontoire.json') && !p.conflicts.includes('.claude/remontoire.json')) {
    fs.writeFileSync(path.join(root, '.remontoire.json'), JSON.stringify(configFor(answers), null, 2) + '\n');
  }
  const giPath = path.join(root, '.gitignore');
  const existing = fs.existsSync(giPath) ? fs.readFileSync(giPath, 'utf8') : '';
  const have = existing.split('\n').map((l) => l.trim());
  const missing = IGNORE_LINES.filter((l) => !have.includes(l));
  if (missing.length) {
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
    fs.writeFileSync(giPath, existing + sep + missing.join('\n') + '\n');
  }
  return p;
}

async function main(argv) {
  const file = argv.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: rmt init <answers.json> [--apply]');
    return 3;
  }
  let answers;
  try {
    answers = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error('rmt init: cannot read answers file: ' + file);
    return 3;
  }
  let root;
  try {
    root = topLevel(process.cwd());
  } catch (e) {
    console.error('rmt init: not inside a git repository');
    return 3;
  }
  const applying = argv.includes('--apply');
  const p = applying ? apply(root, answers) : plan(root, answers);
  console.log(applying ? 'Created:' : 'Would create:');
  for (const f of p.create) console.log('  ' + f);
  console.log('Conflicts (existing files, left untouched):');
  for (const f of p.conflicts) console.log('  ' + f);
  if (hostOf(answers) !== 'antigravity') {
    console.log('Settings merge: permissions.allow gets Bash(rmt:*) in .claude/settings.json');
  }
  if (p.statusLineKept) {
    console.log('statusLine kept: ' + p.statusLineKept);
    if (!/^rmt statusline(\s|$)/.test(p.statusLineKept.trim())) {
      console.log('  To report the session spend estimate, wrap it by hand: ' + wrapCommand(p.statusLineKept));
    }
  }
  console.log('Also: .remontoire.json, .gitignore lines ' + IGNORE_LINES.join(', '));
  return 0;
}

module.exports = { render, plan, configFor, main };
