const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('./config');
const { readUsage, usageState, hhmm } = require('./usage');

const DIR = process.env.AUTOPILOT_DIR || path.join(os.tmpdir(), 'claude-autopilot');

function limits(cwd) {
  let a = { pause5h: 80, stop7d: 90, padSeconds: 120 };
  try {
    a = loadConfig(cwd || process.cwd()).config.autopilot;
  } catch (e) {}
  return {
    limit5h: Number(process.env.AUTOPILOT_5H || a.pause5h),
    limit7d: Number(process.env.AUTOPILOT_7D || a.stop7d),
    padMs: Number(process.env.AUTOPILOT_PAD_SECONDS || a.padSeconds) * 1000,
  };
}

const LIMIT_5H = limits().limit5h;
const LIMIT_7D = limits().limit7d;

function flagPath(sid) {
  return path.join(DIR, String(sid || '').replace(/[^\w-]/g, ''));
}
function isOn(sid) {
  return process.env.AUTOPILOT === '1' || (!!sid && fs.existsSync(flagPath(sid)));
}
async function usage() {
  const u = await readUsage();
  if (!u) throw new Error('usage unavailable');
  return u;
}
function pct(w) {
  return (w && w.utilization) || 0;
}
function msUntilReset(w, padMs) {
  const pad = padMs === undefined ? limits().padMs : padMs;
  return Math.max(0, new Date(w.resets_at).getTime() - Date.now()) + pad;
}

async function gate(cwd, sid) {
  try {
    const L = limits(cwd);
    if (sid && require('./goal').readGoal(sid)?.doneAt) return 'stop';
    const s = await usageState();
    const u = s.data;
    if (sid && loadConfig(cwd).found && (await require('./budget').state(cwd, sid, u)).level === 'spent') return 'stop';
    if (s.kind === 'limited') return String(s.blockedUntil > Date.now() ? Math.max(1, Math.ceil((s.blockedUntil - Date.now()) / 1000)) : 60);
    if (!u) return 'stop';
    if (pct(u.seven_day) >= L.limit7d) return 'stop';
    if (pct(u.five_hour) >= L.limit5h && u.five_hour.resets_at) return String(Math.ceil(msUntilReset(u.five_hour, L.padMs) / 1000));
    return '0';
  } catch (e) {
    return 'stop';
  }
}

function sessionId(env = process.env) {
  return env.RMT_SESSION_ID || env.CLAUDE_CODE_SESSION_ID || env.ANTIGRAVITY_CONVERSATION_ID || null;
}

async function main(argv) {
  const cmd = argv[0];
  if (cmd === 'gate') {
    console.log(await gate(process.cwd(), sessionId()));
    return 0;
  }
  const sid = sessionId();
  if (!sid) {
    console.log('no CLAUDE_CODE_SESSION_ID');
    return 1;
  }
  const f = flagPath(sid);
  let note = '';
  if (cmd === 'on') {
    const s = await usageState();
    if (s.kind === 'unavailable') {
      console.log('usage unavailable (' + s.error + '): autopilot cannot pace itself, not enabled');
      return 1;
    }
    if (s.kind === 'limited') note = 'usage endpoint failing (' + s.error + '): autopilot paces itself once it answers';
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(f, new Date().toISOString());
  } else if (cmd === 'off') {
    try {
      fs.unlinkSync(f);
    } catch (e) {}
    try {
      fs.unlinkSync(f + '.pause');
    } catch (e) {}
  } else if (cmd !== 'status') {
    console.log('usage: rmt autopilot on|off|status|gate');
    return 1;
  }
  const L = limits(process.cwd());
  console.log('autopilot ' + (fs.existsSync(f) ? 'on' : 'off') + ' (pause at 5h >= ' + L.limit5h + '%, no resume at 7d >= ' + L.limit7d + '%)');
  if (note) console.log(note);
  const read = (ext) => {
    try {
      return JSON.parse(fs.readFileSync(f + ext, 'utf8'));
    } catch (e) {
      return {};
    }
  };
  const p = read('.pause');
  const w = read('.wake');
  console.log('pause: ' + (p.until ? p.kind + ' until ' + hhmm(p.until) : 'none'));
  console.log('next wake: ' + (w.fireAt && !w.firedAt && !w.cancelledAt ? hhmm(w.fireAt) : 'none'));
  console.log('last wake: ' + (w.firedAt ? hhmm(w.firedAt) : 'none'));
  return 0;
}

module.exports = { DIR, LIMIT_5H, LIMIT_7D, limits, flagPath, sessionId, isOn, usage, pct, msUntilReset, gate, main };
