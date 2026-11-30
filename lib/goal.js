const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { loadConfig } = require('./config');
const { topLevel, commonDir, winPath } = require('./git');
const { bashShell } = require('./shell');

// Required lazily: keeps this module free of load-order cycles with autopilot.
function ap() {
  return require('./autopilot');
}

function goalPath(sid) {
  return path.join(ap().DIR, String(sid || '').replace(/[^\w-]/g, '') + '.goal.json');
}

function readGoal(sid) {
  try {
    const g = JSON.parse(fs.readFileSync(goalPath(sid), 'utf8'));
    if (g && typeof g === 'object' && typeof g.text === 'string') {
      return { text: g.text, task: g.task == null ? null : g.task, check: g.check == null ? null : g.check, setAt: g.setAt || null, doneAt: g.doneAt || null };
    }
  } catch (e) {
    /* missing or corrupt */
  }
  return null;
}

function writeGoal(sid, goal) {
  fs.mkdirSync(ap().DIR, { recursive: true });
  fs.writeFileSync(goalPath(sid), JSON.stringify(goal));
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch (e) {
    /* already gone */
  }
  try {
    child.kill('SIGKILL');
  } catch (e) {
    /* already gone */
  }
}

function runCheck(cmd, cwd, timeoutMs) {
  // Output goes to a file, not pipes: a surviving grandchild would otherwise hold
  // the pipes open. On timeout the whole tree is killed (the shell alone is not enough).
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-goal-'));
  const tmp = path.join(tmpDir, 'out.txt');
  const fd = fs.openSync(tmp, 'w');
  const finish = (res) => {
    let out = '';
    try {
      out = fs.readFileSync(tmp, 'utf8');
    } catch (e) {
      /* ignore */
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      /* ignore */
    }
    if (res.timedOut) return { ok: false, tail: 'check timed out after ' + Math.round(timeoutMs / 1000) + 's' };
    if (res.error) return { ok: false, tail: String(res.error.message) };
    const lines = out.replace(/\s+$/, '').split(/\r?\n/);
    return { ok: res.code === 0, code: res.code, tail: lines.slice(-20).join('\n') };
  };
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, { cwd, shell: bashShell(), stdio: ['ignore', fd, fd], windowsHide: true, detached: process.platform !== 'win32' });
    } catch (e) {
      fs.closeSync(fd);
      return resolve(finish({ error: e }));
    }
    fs.closeSync(fd);
    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(finish({ ...res, timedOut }));
    };
    child.on('error', (error) => done({ error }));
    child.on('exit', (code) => done({ code }));
  });
}

function nextTask(cwd, exclude) {
  try {
    const { config } = loadConfig(cwd);
    const root = path.dirname(commonDir(cwd));
    const text = fs.readFileSync(path.join(root, config.state.plan), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*[-*]\s+\[ \]\s+(.*\S)\s*$/.exec(line);
      if (!m) continue;
      if (exclude && m[1].includes(exclude)) continue;
      return m[1];
    }
  } catch (e) {
    /* no plan */
  }
  return null;
}

function untickedLine(cwd, task) {
  try {
    const { config } = loadConfig(cwd);
    const root = path.dirname(commonDir(cwd));
    const text = fs.readFileSync(path.join(root, config.state.plan), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*[-*]\s+\[ \]\s+(.*\S)\s*$/.exec(line);
      if (m && m[1].includes(task)) return m[1];
    }
  } catch (e) {
    /* no plan */
  }
  return null;
}

function quote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function wrapUp(goal, cwd) {
  const { config } = loadConfig(cwd);
  const date = new Date().toISOString().slice(0, 10);
  const steps = [
    'Goal done: ' + goal.text,
    '1. Commit the work (git add and git commit; the tree may be dirty).',
    '2. Add a dated STATUS line to ' + config.state.status + ' (' + date + ': what finished, what is next).',
    '3. Write the handoff: note anything the next session must know in ' + config.state.status + '.',
    '4. Next session: set the next goal.',
  ];
  const open = goal.task ? untickedLine(cwd, goal.task) : null;
  if (open) steps.push('   PLAN line for this task is still unticked: "' + open + '". Tick it once the merge is on ' + config.git.base + '.');
  const next = nextTask(cwd, goal.task || goal.text);
  if (next) {
    let line = 'rmt goal set ' + quote(next) + ' --task ' + quote(next);
    if (goal.check) line += ' --check ' + quote(goal.check);
    steps.push('   ' + line);
  }
  return steps.join('\n');
}

function describe(g) {
  let s = 'goal: ' + g.text;
  if (g.task) s += ' (task: ' + g.task + ')';
  if (g.check) s += ' [check: ' + g.check + ']';
  if (g.doneAt) s += ' (done ' + g.doneAt + ')';
  return s;
}

function parseSet(args) {
  const out = { text: null, task: null, check: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--task') out.task = args[++i] == null ? null : args[i];
    else if (args[i] === '--check') out.check = args[++i] == null ? null : args[i];
    else if (out.text === null) out.text = args[i];
  }
  return out;
}

async function main(argv) {
  const sub = argv[0];
  const sid = ap().sessionId();
  if (!sid) {
    console.error('no session id (RMT_SESSION_ID or CLAUDE_CODE_SESSION_ID)');
    return 1;
  }
  const cwd = winPath(process.cwd());
  if (sub === 'set') {
    const p = parseSet(argv.slice(1));
    if (!p.text) {
      console.error('usage: rmt goal set <text> [--task <t>] [--check <c>]');
      return 2;
    }
    const g = { text: p.text, task: p.task, check: p.check, setAt: new Date().toISOString(), doneAt: null };
    writeGoal(sid, g);
    console.log(describe(g));
    return 0;
  }
  if (sub === 'status') {
    const g = readGoal(sid);
    console.log(g ? describe(g) : 'no goal');
    return 0;
  }
  if (sub === 'clear') {
    try {
      fs.unlinkSync(goalPath(sid));
    } catch (e) {
      /* already gone */
    }
    console.log('no goal');
    return 0;
  }
  if (sub === 'done') {
    const g = readGoal(sid);
    if (!g) {
      console.log('no goal');
      return 1;
    }
    if (g.check) {
      const { config } = loadConfig(cwd);
      let root = cwd;
      try {
        root = topLevel(cwd) || cwd;
      } catch (e) {
        /* not a git repo: run in cwd */
      }
      const r = await runCheck(g.check, root, config.goal.checkTimeoutSeconds * 1000);
      if (!r.ok) {
        console.log('goal check failed' + (r.code == null ? '' : ' (exit ' + r.code + ')') + ': ' + g.check);
        console.log(r.tail);
        return 1;
      }
    }
    g.doneAt = new Date().toISOString();
    writeGoal(sid, g);
    console.log(wrapUp(g, cwd));
    return 0;
  }
  console.error('usage: rmt goal set|status|done|clear');
  return 2;
}

module.exports = { goalPath, readGoal, writeGoal, runCheck, nextTask, wrapUp, main };
