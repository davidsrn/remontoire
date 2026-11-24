const fs = require('fs');
const path = require('path');
const { coordDir } = require('./coord');
const { loadConfig } = require('./config');
const { branch } = require('./git');

const CMDS = ['byebye', 'pause', 'resume', 'report', 'sync', 'say'];

function dir(cwd) {
  return process.env.BROADCAST_DIR || path.join(coordDir(cwd), 'broadcast');
}

function list(d) {
  try {
    return fs
      .readdirSync(d)
      .filter((f) => /^\d+\.json$/.test(f))
      .map((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')))
      .sort((a, b) => a.id - b.id);
  } catch (e) {
    return [];
  }
}

function live(d) {
  const now = Date.now();
  return list(d).filter((b) => now < b.expires);
}

function conf(cwd) {
  try {
    return loadConfig(cwd || process.cwd()).config;
  } catch (e) {
    return { state: { status: 'STATUS.md' }, git: { worktreeDir: 'worktrees' } };
  }
}

function message(b, sub, cwd) {
  const statusFile = conf(cwd).state.status;
  const h = '[broadcast ' + b.cmd + ' ' + b.id + '] ';
  const ack = (note) => 'run `rmt broadcast ack ' + b.id + ' "' + (note || '<one line>') + '"`';
  if (sub) {
    if (b.cmd === 'byebye' || b.cmd === 'pause') return h + 'The user is ' + (b.cmd === 'byebye' ? 'shutting down soon' : 'pausing all work') + '. Stop at the next safe point: commit what you have on your branch (a WIP commit is fine), start no new steps, and end now with your report, listing what is unfinished.';
    if (b.cmd === 'say') return h + 'Message from the user: ' + b.text;
    return null;
  }
  switch (b.cmd) {
    case 'byebye':
      return h + 'The user shuts down the PC in ' + b.minutes + ' min. Stop starting new work and leave everything ready for a fresh session. ' +
        '1) Running workers got this too: wait at most ~' + Math.max(1, Math.floor(b.minutes / 2)) + ' min for their reports and record what they say; do not verify gates now. ' +
        '2) Commit work in progress on your task branch (a WIP commit is fine; never task work on main) and push the branch to origin. ' +
        '3) Run `rmt autopilot off`. ' +
        '4) Handoff: `rmt coord wait status-md "handoff"`, add at most 5 lines at the top of ' + statusFile + ' (below line 1) naming your branch/worktree, its state, anything uncommitted or unverified, and the next step; commit on main, push main, `rmt coord release status-md`. ' +
        '5) ' + ack('handoff written, branch pushed') + '. 6) `rmt coord bye` (releases your locks), then end the turn. Do not ask the user anything; they are leaving.';
    case 'pause':
      return h + 'Pause: launch nothing new. Let running workers finish and record their results, commit work in progress on your branch, turn autopilot off if it is on (say so in the ack), ' + ack() + ', then end the turn and wait for a resume broadcast or the user.';
    case 'resume':
      return h + 'Resume the work you paused (turn autopilot back on if you had it on); if you were not paused, carry on. ' + ack() + '.';
    case 'report':
      return h + 'Status request: ' + ack('<task> | <branch> | <state> | <blockers>') + ', then carry on (end the turn if you were idle).';
    case 'sync':
      return h + 'main moved on origin. At the next safe point: `git pull --ff-only` on main, merge main into your task branch in its worktree, rerun your gate if the merge touched your files. ' + ack() + ', then carry on.';
    case 'say':
      return h + 'Message from the user: ' + b.text + ' Take it into account; ' + ack() + ', then carry on (end the turn if you were idle).';
  }
  return null;
}

function who() {
  if (process.env.COORD_WHO) return process.env.COORD_WHO;
  let b = '';
  try {
    b = branch(process.cwd());
  } catch (e) {}
  if (!b || b === 'main' || b === 'master' || b === 'HEAD') b = 'session-' + String(process.env.CLAUDE_CODE_SESSION_ID || process.pid).slice(0, 8);
  return b.replace(/[^\w.-]/g, '-');
}

function state(b, d) {
  const a = path.join(d, b.id + '.acks');
  const acks = fs.existsSync(a) ? fs.readdirSync(a).map((f) => [f.replace(/\.txt$/, ''), fs.readFileSync(path.join(a, f), 'utf8').trim()]) : [];
  let sessions = [];
  try {
    sessions = fs.readdirSync(path.join(coordDir(), 'sessions'));
  } catch (e) {}
  const done = new Set(acks.map((x) => x[0]));
  return { acks, pending: sessions.filter((x) => !done.has(x)) };
}

function ago(ms) {
  const s = Math.round(ms / 1000);
  return s < 120 ? s + 's' : Math.round(s / 60) + 'm';
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function statusCmd(d, args) {
  const wait = args.includes('--wait');
  const rest = args.filter((a) => a !== '--wait');
  const all = list(d);
  const b = rest[0] && rest[0].length > 9 ? all.find((x) => String(x.id) === rest[0]) : all[all.length - 1];
  if (!b) {
    console.log('no broadcasts');
    return 0;
  }
  const secs = rest.find((a) => /^\d{1,5}$/.test(a));
  const deadline = Date.now() + (secs ? Number(secs) : b.minutes ? b.minutes * 60 : 300) * 1000;
  const show = () => {
    const st = state(b, d);
    console.log(b.cmd + (b.text ? ' "' + b.text + '"' : '') + (b.minutes ? ' ' + b.minutes + ' min' : '') + ' | id ' + b.id + ' | sent ' + ago(Date.now() - b.id) + ' ago' + (Date.now() < b.expires ? '' : ' | expired'));
    for (const [w, n] of st.acks) console.log('  acked   ' + w + ': ' + n);
    for (const p of st.pending) console.log('  pending ' + p + ' (coord session board)');
    return st.pending;
  };
  if (!wait) {
    show();
    return 0;
  }
  for (;;) {
    if (!state(b, d).pending.length) {
      show();
      console.log('All sessions on the coord board have acked' + (b.cmd === 'byebye' ? ': safe to shut down.' : '.'));
      return 0;
    }
    if (Date.now() >= deadline) {
      const p = show();
      console.log('Deadline reached; still missing: ' + p.join(', '));
      return 2;
    }
    await sleep(Number(process.env.BROADCAST_POLL_SECONDS || 5) * 1000);
  }
}

function welcomeCmd(d) {
  const bye = list(d).filter((x) => x.cmd === 'byebye').pop();
  if (!bye) {
    console.log('no byebye broadcast found');
    return 0;
  }
  const c = conf();
  const statusFile = c.state.status;
  const wtDir = c.git.worktreeDir;
  const root = path.dirname(coordDir());
  let handoffs = [];
  try {
    handoffs = fs.readFileSync(path.join(root, statusFile), 'utf8').split(/\r?\n/).slice(1, 40).filter((l) => l.startsWith('HANDOFF'));
  } catch (e) {}
  const st = state(bye, d);
  console.log('Last byebye ' + ago(Date.now() - bye.id) + ' ago. Start one session per block below (paste the prompt).');
  for (const [w, n] of st.acks) {
    const wt = path.join(root, wtDir, w);
    const h = handoffs.find((l) => l.includes(w));
    console.log('\n--- ' + w + (fs.existsSync(wt) ? ' (worktree ' + wtDir + '/' + w + ')' : ''));
    console.log('Follow AGENTS.md "Every run". You are resuming session ' + w + ' after a byebye (its ack: "' + n + '").' + (h ? ' Its ' + statusFile + ' handoff starts: "' + h.slice(0, 160) + '".' : ' Find its handoff in ' + statusFile + '.') + ' Check git status' + (fs.existsSync(wt) ? ' in ' + wtDir + '/' + w : '') + ' and run rmt coord status first, then continue that work.');
  }
  if (!st.acks.length) console.log('Nobody acked that byebye; read the HANDOFF lines at the top of ' + statusFile + '.');
  return 0;
}

async function main(argv) {
  const [cmd, ...args] = argv;
  let d;
  try {
    d = dir();
  } catch (e) {
    console.log('broadcast: ' + e.message);
    return 1;
  }
  if (CMDS.includes(cmd)) {
    if (cmd === 'say' && !args.length) {
      console.log('say needs a text');
      return 1;
    }
    const id = Date.now();
    const minutes = cmd === 'byebye' ? Number(args[0] || 10) : 0;
    const b = { id, cmd, text: cmd === 'say' ? args.join(' ') : '', minutes, created: new Date(id).toISOString(), expires: id + (cmd === 'byebye' ? minutes + 30 : 60) * 60000 };
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, id + '.json'), JSON.stringify(b));
    console.log('broadcast ' + id + ' ' + cmd + ' sent; sessions pick it up at their next tool call or turn end. Acks: rmt broadcast status');
    return 0;
  }
  if (cmd === 'ack') {
    const [id, ...note] = args;
    if (!/^\d+$/.test(id || '')) {
      console.log('usage: ack <id> "<note>"');
      return 1;
    }
    const a = path.join(d, id + '.acks');
    fs.mkdirSync(a, { recursive: true });
    fs.writeFileSync(path.join(a, who() + '.txt'), note.join(' ') + '\n');
    console.log('acked ' + id + ' as ' + who());
    return 0;
  }
  if (cmd === 'status') return statusCmd(d, args);
  if (cmd === 'welcome') return welcomeCmd(d);
  if (cmd === 'halted') {
    const l = live(d).filter((b) => ['byebye', 'pause', 'resume'].includes(b.cmd));
    return l.length && l[l.length - 1].cmd !== 'resume' ? 0 : 1;
  }
  console.log('usage: rmt broadcast byebye [minutes] | pause | resume | report | sync | say <text> | status [id] [--wait [s]] | welcome | ack <id> "<note>" | halted');
  return 1;
}

module.exports = { dir, list, live, message, main };
