const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { topLevel, git } = require('./git');
const { LINE, gitHookState, installGitHook } = require('./githook');
const { CONFIG_VERSION, DEFAULTS, hostList, loadConfig } = require('./config');

const TEMPLATES = path.join(__dirname, '..', 'skills', 'workflow-init', 'templates');
const DOCS_ALLOW = ['**/*.md', 'docs/**', '.remontoire.json', '.claude/**', '.agents/**', '.gitignore'];
const IGNORE_LINES = ['worktrees/', '.coord/', '.remontoire.local.json'];
const ARCHIVE_NAME = 'STATUS_ARCHIVE.md';
const PRIVATE_MARKER = '# remontoire private notes';
const PRIVATE_EXTRA = ['DECISIONS.md', 'NICE_TO_HAVE.md', 'docs/specs/', 'docs/superpowers/'];
const SKIP_DIRS = ['.git', 'node_modules', 'worktrees', '.coord'];
const DATA_FILES = ['STATUS.md', 'PLAN.md', 'QUESTIONS.md', 'DECISIONS.md', 'NICE_TO_HAVE.md'];
const DUPLICATE_COMMANDS = ['.claude/commands/broadcast.md', '.claude/commands/welcome.md'];

function hostsOf(answers) {
  return hostList({ host: answers.host, hosts: answers.hosts });
}

function render(template, answers) {
  answers = { archive: DEFAULTS.state.archive, ...answers };
  answers.localMode = answers.mode === 'local';
  answers.remoteMode = answers.mode !== 'local';
  answers.privateNotes = Boolean(answers.privateNotes);
  answers.publicNotes = !answers.privateNotes;
  answers.publicRemote = answers.publicNotes && answers.remoteMode;
  answers.publicLocal = answers.publicNotes && answers.localMode;
  answers.coordRemote = Boolean(answers.coordination) && answers.publicRemote;
  answers.coordLocal = Boolean(answers.coordination) && answers.publicLocal;
  answers.coordPrivate = Boolean(answers.coordination) && answers.privateNotes;
  const kept = template.replace(/\{\{#if (\w+)\}\}\n?([\s\S]*?)\{\{\/if\}\}\n?/g, (m, key, body) => (answers[key] ? body : ''));
  return kept.replace(/\{\{(\w+)\}\}/g, (m, key) => (answers[key] === undefined ? '' : String(answers[key])));
}

function renderHash(text) {
  return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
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

function findArchive(root) {
  try {
    const out = git(root, ['ls-files', '--', '*' + ARCHIVE_NAME]);
    const hit = out.split(/\r?\n/).filter(Boolean).find((f) => path.posix.basename(f) === ARCHIVE_NAME && f !== DEFAULTS.state.archive);
    if (hit) return hit;
    if (out) return null;
  } catch (e) {}
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.includes(e.name)) stack.push(r);
      } else if (e.name === ARCHIVE_NAME && r !== DEFAULTS.state.archive) return r;
    }
  }
  return null;
}

function renderContext(root, answers) {
  const stack = answers.stack;
  const ctx = { ...answers, archive: answers.archive || DEFAULTS.state.archive, lowModel: answers.lowModel || DEFAULTS.models.low };
  const nvmrc = fs.existsSync(path.join(root, '.nvmrc'));
  ctx.nodeNvmrc = stack === 'node' && nvmrc;
  ctx.nodeLts = stack === 'node' && !nvmrc;
  ctx.stackPython = stack === 'python';
  ctx.stackJava = stack === 'java';
  ctx.stackGradle = stack === 'java' && (answers.gradle !== undefined ? !!answers.gradle : /gradle/i.test(String(answers.testCommand || '')) || fs.existsSync(path.join(root, 'gradlew')));
  return ctx;
}

function templateFiles(answers) {
  const hosts = hostsOf(answers);
  return walk(TEMPLATES).filter((f) => {
    if (!answers.ci && f === '.github/workflows/ci.yml') return false;
    if (answers.archive && answers.archive !== DEFAULTS.state.archive && f === DEFAULTS.state.archive) return false;
    if (!answers.reReviewer && (f === '.claude/agents/re-reviewer.md' || f === '.agents/agents/re-reviewer.md')) return false;
    if (!hosts.includes('claude') && (f === 'CLAUDE.md' || f.startsWith('.claude/'))) return false;
    if (!hosts.includes('antigravity') && f.startsWith('.agents/')) return false;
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

function pluginHookNames() {
  const names = new Set();
  const hooks = readJson(path.join(__dirname, '..', 'hooks', 'hooks.json')).hooks || {};
  for (const groups of Object.values(hooks)) {
    for (const g of groups) {
      for (const h of g.hooks || []) {
        const m = /([\w-]+\.js)/.exec(String(h.command || ''));
        if (m) names.add(m[1]);
      }
    }
  }
  return names;
}

function isPluginHookScript(name, names) {
  return names.has(name) || /^guard-.*-commit\.js$/.test(name);
}

function findDuplicates(root, answers) {
  const out = [];
  if (!hostsOf(answers).includes('claude')) return out;
  for (const f of DUPLICATE_COMMANDS) if (fs.existsSync(path.join(root, f))) out.push(f);
  const s = readJson(path.join(root, '.claude', 'settings.json'));
  if (!s || !s.hooks || typeof s.hooks !== 'object') return out;
  const names = pluginHookNames();
  for (const [event, groups] of Object.entries(s.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      for (const h of (g && g.hooks) || []) {
        const cmd = h && typeof h.command === 'string' ? h.command : '';
        const scripts = cmd.match(/[\w.-]+\.js/g) || [];
        if (scripts.some((n) => isPluginHookScript(n, names))) out.push('.claude/settings.json hooks.' + event + ': ' + cmd);
      }
    }
  }
  return out;
}

function missingIgnoreLines(root) {
  const giPath = path.join(root, '.gitignore');
  const have = (fs.existsSync(giPath) ? fs.readFileSync(giPath, 'utf8') : '').split('\n').map((l) => l.trim());
  return IGNORE_LINES.filter((l) => !have.includes(l));
}

function leafKeys(obj, prefix = '') {
  const out = [];
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) out.push(...leafKeys(v, prefix + k + '.'));
    else out.push(prefix + k);
  }
  return out;
}

function hasKey(obj, key) {
  let cur = obj;
  for (const k of key.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return false;
    cur = cur[k];
  }
  return true;
}

function missingConfigKeys(root, configPath, answers) {
  const raw = readJson(path.join(root, configPath));
  if (!raw) return [];
  return leafKeys(configFor(answers)).filter((k) => !k.startsWith('state.templates') && !k.startsWith('state.templateHashes') && !hasKey(raw, k));
}

function privateEntries(state) {
  const s = { ...DEFAULTS.state, ...state };
  return [...new Set([s.status, s.plan, s.questions, s.archive, ...PRIVATE_EXTRA])];
}

function privateExcludeFile(root) {
  return path.resolve(root, git(root, ['rev-parse', '--git-path', 'info/exclude']));
}

function privateExcludeMissing(root, entries) {
  const file = privateExcludeFile(root);
  const have = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split(/\r?\n/).map((l) => l.trim());
  return entries.map((e) => '/' + e).filter((l) => !have.includes(l));
}

function trackedPrivate(root, entries) {
  return entries.filter((e) => git(root, ['ls-files', '--', e]) !== '');
}

function untrackHint(tracked) {
  return 'git rm ' + (tracked.some((e) => e.endsWith('/')) ? '-r ' : '') + '--cached -- ' + tracked.join(' ');
}

function plan(root, answers) {
  const found = answers.archive ? null : findArchive(root);
  if (found) answers = { ...answers, archive: found };
  const hosts = hostsOf(answers);
  const configPath = ['.remontoire.json', '.claude/remontoire.json'].find((f) => fs.existsSync(path.join(root, f))) || null;
  const initialised = configPath !== null;
  const create = [];
  const conflicts = [];
  const drift = [];
  const ctx = initialised ? renderContext(root, answers) : null;
  const lf = (t) => t.replace(/\r\n/g, '\n');
  for (const f of templateFiles(answers)) {
    const dest = path.join(root, f);
    if (!fs.existsSync(dest)) create.push(f);
    else if (!initialised) conflicts.push(f);
    else if (lf(fs.readFileSync(dest, 'utf8')) !== lf(render(fs.readFileSync(path.join(TEMPLATES, f), 'utf8'), ctx))) drift.push(f);
  }
  let settingsMerge = null;
  let settingsChanged = false;
  const settingsParts = [];
  if (hosts.includes('claude')) {
    settingsMerge = mergedSettings(root, answers);
    if (settingsMerge === null) conflicts.push('.claude/settings.json');
    else {
      const before = readJson(path.join(root, '.claude', 'settings.json'));
      settingsChanged = JSON.stringify(settingsMerge) !== JSON.stringify(before);
      if (!(before.permissions && Array.isArray(before.permissions.allow) && before.permissions.allow.includes('Bash(rmt:*)'))) settingsParts.push('Bash(rmt:*) in permissions.allow');
      if (settingsMerge.statusLine && !before.statusLine) settingsParts.push('a statusLine');
    }
  }
  let statusLineKept = null;
  if (hosts.includes('claude') && statusLineCommand(answers)) statusLineKept = existingStatusLine(root);
  const entries = answers.privateNotes ? privateEntries({ ...(initialised ? loadConfig(root).config.state : {}), archive: answers.archive || DEFAULTS.state.archive }) : [];
  const privateMissing = entries.length ? privateExcludeMissing(root, entries) : [];
  const privateTracked = entries.length ? trackedPrivate(root, entries) : [];
  return { create, conflicts, drift, initialised, configPath, settingsMerge, settingsChanged, settingsParts, ignoreMissing: missingIgnoreLines(root), missingKeys: initialised ? missingConfigKeys(root, configPath, answers) : [], statusLineKept, privateMissing, privateTracked, duplicates: findDuplicates(root, answers), gitHook: gitHookState(root), archive: answers.archive || null };
}

function configFor(answers) {
  const hosts = hostsOf(answers);
  const docs = answers.docsOnProtected || answers.mode === 'local';
  const usage = {};
  if (answers.sessionUsd !== undefined) usage.sessionUsd = answers.sessionUsd;
  if (answers.sessionPct !== undefined) usage.sessionPct = answers.sessionPct;
  return {
    version: CONFIG_VERSION,
    hosts,
    ...(answers.stack ? { stack: answers.stack } : {}),
    git: {
      mode: answers.mode,
      base: answers.base,
      protected: Array.isArray(answers.protected) ? answers.protected : answers.mode === 'gitflow' && answers.base !== 'main' ? [answers.base, 'main'] : [answers.base],
      allowOnProtected: docs ? DOCS_ALLOW : [],
      merge: answers.merge,
    },
    ...(Object.keys(usage).length ? { usage } : {}),
    goal: { check: answers.testCommand || '' },
    coord: {
      enabled: !!answers.coordination,
      multiRepo: answers.multiRepo !== undefined ? answers.multiRepo : DEFAULTS.coord.multiRepo,
      locks: JSON.parse(JSON.stringify(DEFAULTS.coord.locks)),
    },
    state: { archive: answers.archive || DEFAULTS.state.archive, ...(answers.privateNotes ? { private: true } : {}), templates: {}, templateHashes: {} },
    models: {
      low: answers.lowModel || DEFAULTS.models.low,
      medium: answers.workerModel || 'sonnet',
      high: answers.plannerModel || 'opus',
      forceEffort: '',
      ...(answers.agyHigh ? { antigravity: { low: answers.agyLow, medium: answers.agyMedium, high: answers.agyHigh } } : {}),
    },
  };
}

function renderConflicts(root, answers, dir) {
  const p = plan(root, answers);
  const ctx = renderContext(root, p.archive ? { ...answers, archive: p.archive } : answers);
  const written = [];
  for (const f of p.conflicts.concat(p.drift)) {
    const src = path.join(TEMPLATES, f);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(dir, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, render(fs.readFileSync(src, 'utf8'), ctx));
    written.push(f);
  }
  return written;
}

function apply(root, answers) {
  const p = plan(root, answers);
  if (p.archive) answers = { ...answers, archive: p.archive };
  const ctx = renderContext(root, answers);
  const hashes = {};
  const dataFiles = DATA_FILES.concat(answers.archive || DEFAULTS.state.archive);
  for (const f of p.create) {
    const dest = path.join(root, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const text = render(fs.readFileSync(path.join(TEMPLATES, f), 'utf8'), ctx);
    fs.writeFileSync(dest, text);
    if (!dataFiles.includes(f)) hashes[f] = renderHash(text);
  }
  if (!p.initialised) {
    const config = configFor(answers);
    config.state.templates = { version: require('../package.json').version, answers };
    config.state.templateHashes = hashes;
    fs.writeFileSync(path.join(root, '.remontoire.json'), JSON.stringify(config, null, 2) + '\n');
  }
  return applyExtras(root, p, answers);
}

function applyExtras(root, p, answers, opts = {}) {
  if (p.settingsChanged) {
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), JSON.stringify(p.settingsMerge, null, 2) + '\n');
  }
  if (p.ignoreMissing.length && opts.ignoreToExclude) {
    const file = privateExcludeFile(root);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, existing + sep + p.ignoreMissing.join('\n') + '\n');
  } else if (p.ignoreMissing.length) {
    const giPath = path.join(root, '.gitignore');
    const existing = fs.existsSync(giPath) ? fs.readFileSync(giPath, 'utf8') : '';
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
    fs.writeFileSync(giPath, existing + sep + p.ignoreMissing.join('\n') + '\n');
  }
  if (p.privateMissing.length) {
    const file = privateExcludeFile(root);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
    const marker = existing.split(/\r?\n/).some((l) => l.trim() === PRIVATE_MARKER) ? [] : [PRIVATE_MARKER];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, existing + sep + marker.concat(p.privateMissing).join('\n') + '\n');
  }
  p.gitHookResult = installGitHook(root);
  return p;
}

async function main(argv) {
  const renderAt = argv.indexOf('--render');
  const renderDir = renderAt >= 0 ? argv[renderAt + 1] : null;
  const file = argv.find((a, i) => !a.startsWith('--') && (renderAt < 0 || i !== renderAt + 1));
  if (!file || (renderAt >= 0 && !renderDir)) {
    console.error('Usage: rmt init <answers.json> [--apply | --render <dir>]');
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
  if (renderDir) {
    const written = renderConflicts(root, answers, path.resolve(renderDir));
    console.log('Rendered conflicting templates into ' + renderDir + ':');
    for (const f of written) console.log('  ' + f);
    return 0;
  }
  const applying = argv.includes('--apply');
  const p = applying ? apply(root, answers) : plan(root, answers);
  if (p.initialised) console.log('Already initialised (' + p.configPath + ' found).');
  if (p.create.length) {
    console.log(applying ? 'Created:' : 'Would create:');
    for (const f of p.create) console.log('  ' + f);
  }
  if (p.drift.length) {
    console.log('Drift from current templates:');
    for (const f of p.drift) console.log('  ' + f + '  (run /rmt:upgrade)');
  }
  if (p.conflicts.length) {
    console.log('Conflicts (existing files, left untouched):');
    for (const f of p.conflicts) console.log('  ' + f);
  }
  if (p.settingsChanged) {
    console.log('Settings merge: .claude/settings.json gets ' + p.settingsParts.join(' and '));
  }
  if (p.statusLineKept) {
    console.log('statusLine kept: ' + p.statusLineKept);
    if (!/^rmt statusline(\s|$)/.test(p.statusLineKept.trim())) {
      console.log('  To report the session spend estimate, wrap it by hand: ' + wrapCommand(p.statusLineKept));
    }
  }
  if (p.duplicates.length) {
    console.log('Duplicates of plugin pieces:');
    for (const d of p.duplicates) console.log('  ' + d);
  }
  if (p.privateMissing.length) {
    console.log((applying ? 'Private notes: added to .git/info/exclude: ' : 'Private notes: .git/info/exclude gets: ') + p.privateMissing.join(', '));
  }
  if (p.privateTracked.length) {
    console.log('Private notes already tracked (left tracked; to untrack run): ' + untrackHint(p.privateTracked));
  }
  if (p.missingKeys.length) {
    console.log('Config keys missing from ' + p.configPath + ' (defaults apply; add with rmt config set <key> <value>):');
    for (const k of p.missingKeys) console.log('  ' + k);
  }
  if (applying && p.gitHookResult) {
    const g = p.gitHookResult;
    if (g.state === 'installed') console.log('Git hook: installed ' + g.path);
    else if (g.state === 'updated') console.log('Git hook: updated ' + g.path);
    else if (g.state === 'ours') console.log('Git hook: present');
    else console.log('Git hook: foreign ' + g.path + ': add this line: ' + g.line);
  } else if (p.gitHook.state === 'foreign') {
    console.log('Git hook: foreign ' + p.gitHook.path + ': add this line: ' + LINE);
  }
  const also = [];
  if (!p.initialised) also.push('.remontoire.json');
  if (p.ignoreMissing.length) also.push('.gitignore lines ' + p.ignoreMissing.join(', '));
  if (also.length) console.log('Also: ' + also.join(', '));
  return 0;
}

module.exports = { render, plan, configFor, hostsOf, main, templateFiles, renderContext, renderHash, DATA_FILES, applyExtras, privateExcludeFile, privateEntries, untrackHint, TEMPLATES };
