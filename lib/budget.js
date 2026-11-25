const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const { apiBilling, readUsage } = require('./usage');

// Required lazily: autopilot may require this module in turn.
function dir() {
  return require('./autopilot').DIR;
}

function clean(sid) {
  return String(sid || '').replace(/[^\w-]/g, '');
}

function budgetPath(sid) {
  return path.join(dir(), clean(sid) + '.budget.json');
}

function costPath(sid) {
  return path.join(dir(), clean(sid) + '.cost');
}

function mode(cwd) {
  return apiBilling(cwd) ? 'usd' : 'pct';
}

function readBaseline(sid) {
  try {
    const b = JSON.parse(fs.readFileSync(budgetPath(sid), 'utf8'));
    if (b && typeof b.start === 'number' && typeof b.last === 'number') {
      return { start: b.start, last: b.last, resetsAt: b.resetsAt == null ? null : b.resetsAt, carried: Number(b.carried) || 0 };
    }
  } catch (e) {
    /* missing or corrupt: start over */
  }
  return null;
}

function observe(sid, fiveHour) {
  const u = Number(fiveHour && fiveHour.utilization) || 0;
  const resetsAt = (fiveHour && fiveHour.resets_at) || null;
  let b = readBaseline(sid);
  if (!b) {
    b = { start: u, last: u, resetsAt, carried: 0 };
  } else if (b.resetsAt === resetsAt) {
    b.last = u;
  } else {
    b.carried += Math.max(0, b.last - b.start);
    b.start = u;
    b.last = u;
    b.resetsAt = resetsAt;
  }
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(budgetPath(sid), JSON.stringify(b));
  } catch (e) {
    /* best effort */
  }
  return b;
}

function writeCost(sid, usd) {
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(costPath(sid), String(usd));
}

function readCost(sid) {
  try {
    const n = parseFloat(fs.readFileSync(costPath(sid), 'utf8'));
    return Number.isFinite(n) ? n : null;
  } catch (e) {
    return null;
  }
}

async function state(cwd, sid, usage) {
  const m = mode(cwd);
  const cfg = loadConfig(cwd).config.usage;
  const limit = m === 'usd' ? cfg.sessionUsd : cfg.sessionPct;
  let spend = null;
  if (limit > 0) {
    if (m === 'usd') {
      spend = readCost(sid);
    } else {
      const u = usage === undefined ? await readUsage() : usage;
      if (u && u.five_hour) {
        const b = observe(sid, u.five_hour);
        spend = b.carried + Math.max(0, b.last - b.start);
      }
    }
  }
  const frac = spend === null || !(limit > 0) ? null : spend / limit;
  let level = 'ok';
  if (!(limit > 0)) level = 'off';
  else if (frac === null) level = 'unmeasured';
  else if (frac >= 1) level = 'spent';
  else if (frac >= cfg.budgetWarnAt) level = 'warn';
  return { mode: m, spend, limit, frac, level };
}

function fmt(m, n) {
  if (m === 'usd') return '$' + n.toFixed(2);
  return String(Math.round(n * 10) / 10) + ' pts';
}

// Shared with doctor: one line describing the (estimated) spend and limit.
function describe(s) {
  return s.mode + ' ' + fmt(s.mode, s.spend) + '/' + fmt(s.mode, s.limit) + ' (estimate)';
}

// Hook wording: `stop` for a spent budget, `context` for a line to add, neither when quiet.
function notice(s) {
  const nums = () => fmt(s.mode, s.spend) + '/' + fmt(s.mode, s.limit) + ', estimate';
  if (s.level === 'spent') {
    return { stop: 'Session budget spent (' + nums() + '). Launch nothing new, let running workers finish, commit, write the STATUS handoff (say the session goal is unfinished if one is set), run `rmt autopilot off`, and end.' };
  }
  if (s.level === 'warn') {
    return { context: 'Session budget at ' + Math.round(s.frac * 100) + '% (' + nums() + '): finish the current task, launch only ~5 min tasks.' };
  }
  if (s.level === 'unmeasured') {
    return { context: s.mode === 'usd' ? 'Session budget unmeasured: set the status line to `rmt statusline`.' : 'Session budget unmeasured: no 5h usage reading.' };
  }
  return {};
}

async function main(argv) {
  const sid = require('./autopilot').sessionId();
  if (!sid) {
    console.error('no session id (RMT_SESSION_ID or CLAUDE_CODE_SESSION_ID)');
    return 1;
  }
  const s = await state(process.cwd(), sid);
  if (argv.includes('--json')) {
    console.log(JSON.stringify(s));
    return 0;
  }
  if (s.level === 'off') {
    console.log('budget: ' + s.mode + ' off');
    return 0;
  }
  if (s.spend === null) {
    console.log('budget: ' + s.mode + ' unmeasured, limit ' + fmt(s.mode, s.limit) + ' (estimates)');
  } else {
    console.log('budget: ' + s.mode + ' ' + fmt(s.mode, s.spend) + '/' + fmt(s.mode, s.limit) + ' (' + Math.round(s.frac * 100) + '%) ' + s.level);
  }
  console.log('Estimates: ' + (s.mode === 'pct' ? '5h percentage is account-wide: parallel sessions share it' : "Claude Code's client-side estimate at list prices"));
  return 0;
}

module.exports = { mode, observe, writeCost, readCost, state, fmt, describe, notice, main };
