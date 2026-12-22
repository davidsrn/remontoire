const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('./config');
const { topLevel, commonDir, winPath } = require('./git');
const { bashShell, killTree } = require('./shell');
const { parseTaskRef, findLine } = require('./plan');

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
      return { text: g.text, task: g.task == null ? null : g.task, check: g.check == null ? null : g.check, setAt: g.setAt || null, doneAt: g.doneAt || null, worktree: g.worktree || null };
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

async function withGate(cwd, root, config, fn) {
  if (config.gate.parallel === true) return fn();
  const coord = require('./coord');
  let cDir = null;
  try {
    cDir = coord.coordDir(root);
  } catch (e) {
    /* no repo */
  }
  if (!cDir || !fs.existsSync(cDir)) return fn();
  const timeout = config.goal.checkTimeoutSeconds;
  const env = { ...process.env, COORD_TTL: String(timeout + 60) };
  const opts = { cwd: root, env, quiet: true };
  const why = 'gate: ' + path.basename(root);
  let rc = await coord.run(['claim', 'gate', why], opts);
  if (rc === 1) {
    let holder = '';
    try {
      const [who, what] = fs.readFileSync(path.join(cDir, 'locks', 'gate', 'owner'), 'utf8').split(/\r?\n/);
      holder = ' held by ' + who + ' (' + what + ')';
    } catch (e) {
      /* queued or just released */
    }
    console.error('waiting for gate lock' + holder);
    rc = await coord.run(['wait', 'gate', why, String(timeout * 3)], opts);
    if (rc === 2) {
      console.error('timed out waiting for gate lock');
      return { ok: false, tail: 'gate lock busy' };
    }
  }
  try {
    return await fn();
  } finally {
    if (rc === 0) await coord.run(['release', 'gate'], opts);
  }
}

function sameTaskRef(a, b) {
  return !!a && !!b && a.id.toLowerCase() === b.id.toLowerCase() && (a.sub || '').toLowerCase() === (b.sub || '').toLowerCase();
}

function nextTask(cwd, exclude) {
  try {
    const { config } = loadConfig(cwd);
    const root = path.dirname(commonDir(cwd));
    const lines = fs.readFileSync(path.join(root, config.state.plan), 'utf8').split(/\r?\n/);
    const boxRe = /^(\s*)[-*]\s+\[( |x|X)\]\s+(.*\S)\s*$/;
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      const m = boxRe.exec(lines[i]);
      if (m) items.push({ line: i, indent: m[1].length, ticked: m[2] !== ' ', text: m[3] });
    }
    const candidates = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.ticked) continue;
      let hasChild = false;
      const children = [];
      for (let j = i + 1; j < items.length && items[j].indent > it.indent; j++) {
        hasChild = true;
        if (!items[j].ticked) children.push(items[j]);
      }
      if (hasChild) {
        const pRef = parseTaskRef(it.text);
        for (const ch of children) candidates.push(pRef ? pRef.id + ' ' + ch.text : ch.text);
        while (i + 1 < items.length && items[i + 1].indent > it.indent) i++;
      } else {
        candidates.push(it.text);
      }
    }
    const exRef = exclude ? parseTaskRef(exclude) : null;
    for (const cand of candidates) {
      if (exRef) {
        if (sameTaskRef(parseTaskRef(cand), exRef)) continue;
      } else if (exclude && cand.includes(exclude)) {
        continue;
      }
      return cand;
    }
  } catch (e) {
    /* no plan */
  }
  return null;
}

function real(dir) {
  try {
    return fs.realpathSync.native(dir);
  } catch (e) {
    return path.resolve(dir);
  }
}

function linkedWorktree(cwd) {
  try {
    const top = topLevel(cwd);
    return real(top) === real(path.dirname(commonDir(cwd))) ? null : top;
  } catch (e) {
    return null;
  }
}

// The goal may be finished from another checkout than the one the work is in.
function checkRoot(cwd, g) {
  if (g.worktree && fs.existsSync(g.worktree)) return g.worktree;
  let root;
  try {
    root = topLevel(cwd) || cwd;
  } catch (e) {
    return cwd;
  }
  const ref = g.task && !g.worktree && !linkedWorktree(cwd) ? parseTaskRef(g.task) : null;
  if (!ref) return root;
  const own = require('./notify')
    .parseWorktrees(root)
    .slice(1)
    .filter((w) => w.branch && sameTaskRef(parseTaskRef(w.branch), ref) && fs.existsSync(w.path));
  return own.length === 1 ? own[0].path : root;
}

function untickedLine(cwd, task) {
  try {
    const { config } = loadConfig(cwd);
    const root = path.dirname(commonDir(cwd));
    const text = fs.readFileSync(path.join(root, config.state.plan), 'utf8');
    const ref = parseTaskRef(task);
    if (ref) {
      const f = findLine(text, ref);
      return f && !f.ticked ? f.text : null;
    }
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
    '2. Record it with `rmt status add "<what finished, what is next>"` (dated ' + date + ' in ' + config.state.status + ').',
    '3. Write the handoff with `rmt handoff "<summary>"` while work stays open, or `rmt handoff --done "<summary>"` when it is finished.',
    '4. Start a new session for the next task: give the user a self-contained continuation prompt (task, branch, next step); the new session sets the next goal.',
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
    const g = { text: p.text, task: p.task, check: p.check, setAt: new Date().toISOString(), doneAt: null, worktree: linkedWorktree(cwd) };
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
      const root = checkRoot(cwd, g);
      let here = cwd;
      try {
        here = topLevel(cwd) || cwd;
      } catch (e) {
        /* not a git repo */
      }
      if (real(here) !== real(root)) console.log('running the check in ' + root);
      const r = await withGate(cwd, root, config, () => runCheck(g.check, root, config.goal.checkTimeoutSeconds * 1000));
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

module.exports = { goalPath, readGoal, writeGoal, runCheck, withGate, nextTask, wrapUp, main };
