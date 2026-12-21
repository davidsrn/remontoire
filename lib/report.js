const fs = require('fs');
const path = require('path');
const events = require('./events');
const { loadConfig } = require('./config');
const { git } = require('./git');
const { BOX } = require('./plan');
const shared = require('./shared');
const usage = require('./usage');

const MAX_COMMITS = 20;
const UNIT = { m: 60000, h: 3600000, d: 86400000 };

const stamp = (t) => new Date(t).toLocaleString('sv').slice(5, 16);

function sinceMs(v) {
  const m = /^(\d+)([mhd])$/.exec(v);
  if (m) return Date.now() - Number(m[1]) * UNIT[m[2]];
  return Date.parse(/^\d{4}-\d\d-\d\d$/.test(v) ? v + 'T00:00' : v);
}

function describe(e) {
  if (e.ev === 'pause') return 'paused until ' + stamp(e.until);
  if (e.ev === 'wake') return 'woken by autopilot';
  if (e.ev === 'stalled') return 'STALLED: no progress after two wakes, autopilot stopped waking it';
  if (e.ev === 'error') return 'turn ended on an API error: ' + e.error;
  if (e.ev === 'notify') return 'notified: ' + e.reason;
  return e.ev;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
}

function boxes(text) {
  const all = text.split(/\r?\n/).map((l) => BOX.exec(l)).filter(Boolean);
  return { ticked: all.filter((m) => m[2] !== ' ').map((m) => m[3]), open: all.filter((m) => m[2] === ' ').length };
}

function planLines(root, file, ms) {
  const now = readText(path.join(root, file));
  if (now === null) return [];
  const b = boxes(now);
  let before = null;
  try {
    const rev = git(root, ['rev-list', '-1', '--before=' + new Date(ms).toISOString(), 'HEAD']);
    before = rev ? new Set(boxes(git(root, ['show', rev + ':' + file])).ticked) : new Set();
  } catch (e) {}
  if (!before) return ['plan: ' + b.open + ' open (no earlier version to compare)'];
  const done = b.ticked.filter((t) => !before.has(t));
  return ['plan: ' + done.length + ' ticked, ' + b.open + ' open', ...done.map((t) => '  ' + t)];
}

function questionLines(root, file) {
  const text = readText(path.join(root, file));
  if (text === null) return [];
  const open = /^## Open[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text.replace(/\r/g, ''));
  const items = open ? open[1].split('\n').filter((l) => /^(?:[-*]|\d+\.|###)\s+\S/.test(l)) : [];
  return ['questions: ' + items.length + ' open', ...items.map((l) => '  ' + l)];
}

async function main(argv) {
  const i = argv.indexOf('--since');
  const ms = sinceMs(i === -1 ? '24h' : argv[i + 1] || '');
  if (!Number.isFinite(ms) || argv.length > (i === -1 ? 0 : 2)) {
    console.error('Usage: rmt report [--since <12h | 2d | date>]');
    return 1;
  }
  let root;
  try {
    root = shared.mainRoot(process.cwd());
  } catch (e) {
    console.error('rmt report: not in a git repository');
    return 1;
  }
  const s = loadConfig(root).config.state;
  const out = ['since ' + stamp(ms)];
  const status = readText(path.join(root, s.status));
  if (status !== null) out.push('status: ' + status.split(/\r?\n/)[0].trim());
  const evs = events.since(root, ms);
  out.push('sessions: ' + (evs.length ? evs.length + (evs.length === 1 ? ' event' : ' events') : 'no events'));
  for (const e of evs) out.push('  ' + stamp(e.at) + ' ' + e.sid.slice(0, 8) + ' ' + describe(e));
  let commits = [];
  try {
    commits = git(root, ['log', '--branches', '--remotes', '--no-merges', '--since=' + new Date(ms).toISOString(), '--format=%h %s'])
      .split('\n')
      .filter(Boolean);
  } catch (e) {}
  out.push('commits: ' + commits.length);
  for (const c of commits.slice(0, MAX_COMMITS)) out.push('  ' + c);
  if (commits.length > MAX_COMMITS) out.push('  and ' + (commits.length - MAX_COMMITS) + ' more');
  out.push(...planLines(root, s.plan, ms), ...questionLines(root, s.questions));
  const u = await usage.readUsage();
  if (u) out.push(usage.fiveHourLine(u));
  console.log(out.join('\n'));
  return 0;
}

module.exports = { main };
