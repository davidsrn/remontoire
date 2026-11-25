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

module.exports = { mode, observe, writeCost, readCost, state };
