const fs = require('fs');
const path = require('path');
const { commonDir, branch } = require('./git');
const shared = require('./shared');

const HELP = `rmt coord <cmd>   state: $COORD_DIR or <main checkout>/.coord ; who: $COORD_WHO or branch (required on main)
  hello "<what>"            register this session
  bye                       drop session, locks and tickets of this who
  claim <res> "<why>"       take lock (exit 1 if held; same owner = beat)
  beat <res>                heartbeat (device locks expire 15 min without one)
  release <res> [--force]   release; --force only for task-*
  wait <res> "<why>" [s]    FIFO queue, prints claimed when acquired; exit 2 on timeout
  status                    sessions, LOCK and QUEUE lines
  multirepo on|off|status   share device locks with other opted-in repos on this machine
res: task-<M> (never expires) or phone, watch, emu-5554 (15 min TTL)
env: COORD_TTL (s), COORD_POLL (s, default 10), COORD_WHO, COORD_DIR
`;

class Exit extends Error {
  constructor(code) {
    super('exit ' + code);
    this.code = code;
  }
}

function write(fd, s) {
  fs.writeSync(fd, s);
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function mtime(p) {
  try {
    return Math.floor(fs.statSync(p).mtimeMs / 1000);
  } catch (e) {
    return null;
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function fmt(s) {
  if (s < 120) return s + 's';
  if (s < 7200) return Math.floor(s / 60) + 'm';
  return Math.floor(s / 3600) + 'h';
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function nsnow() {
  return String(BigInt(Date.now()) * 1000000n + (process.hrtime.bigint() % 1000000n));
}

function sortedNames(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch (e) {
    return [];
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (e) {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (e) {
    return false;
  }
}

function ticketWho(name) {
  return name.slice(name.indexOf('-') + 1);
}

function sanitise(who) {
  let out = '';
  for (const b of Buffer.from(who, 'utf8')) {
    out += b < 128 && /[A-Za-z0-9._\n-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '-';
  }
  return out;
}

function coordDir(cwd = process.cwd(), env = process.env) {
  if (env.COORD_DIR) return env.COORD_DIR;
  return path.join(path.dirname(commonDir(cwd)), '.coord');
}

function makeCtx(cwd, env, who) {
  const D = coordDir(cwd, env);
  const ttl = Number(env.COORD_TTL || 900);
  const poll = Number(env.COORD_POLL || 10);
  const lockDir = (res) => path.join(D, 'locks', res);
  const ownerPath = (res) => path.join(lockDir(res), 'owner');

  function ofield(res, n) {
    try {
      return fs.readFileSync(ownerPath(res), 'utf8').split(/\r?\n/)[n - 1] || '';
    } catch (e) {
      return '';
    }
  }

  function hbAge(res) {
    const m = mtime(ownerPath(res)) ?? mtime(lockDir(res)) ?? now();
    return now() - m;
  }

  const isTask = (res) => res.startsWith('task-');
  const isStale = (res) => !isTask(res) && hbAge(res) > ttl;

  function writeOwner(res, why) {
    fs.writeFileSync(ownerPath(res), `${who}\n${why}\n${cwd}\n${now()}\n`);
  }

  function holderLine(res) {
    const cl = Number(ofield(res, 4)) || now();
    return `held ${res} by ${ofield(res, 1) || '?'} for ${fmt(now() - cl)} (${ofield(res, 2)})`;
  }

  function mkdirExcl(p) {
    try {
      fs.mkdirSync(p);
      return true;
    } catch (e) {
      return false;
    }
  }

  function rmdirQuiet(p) {
    try {
      fs.rmdirSync(p);
    } catch (e) {}
  }

  function tryClaim(res, why) {
    let tries = 0;
    while (tries < 4) {
      tries++;
      if (mkdirExcl(lockDir(res)) || ofield(res, 1) === who) {
        writeOwner(res, why);
        return { code: 0, line: `claimed ${res}` };
      }
      if (isDir(lockDir(res)) && isStale(res)) {
        const g = path.join(D, 'stale', `${res}.guard`);
        if (isDir(g) && now() - (mtime(g) ?? now()) > 30) rmdirQuiet(g);
        if (mkdirExcl(g)) {
          if (isStale(res)) {
            const old = ofield(res, 1);
            try {
              fs.renameSync(lockDir(res), path.join(D, 'stale', `${res}.${now()}.${process.pid}`));
            } catch (e) {}
            if (mkdirExcl(lockDir(res))) {
              writeOwner(res, why);
              rmdirQuiet(g);
              return { code: 0, line: `claimed ${res} (took over stale lock from ${old || '?'})` };
            }
          }
          rmdirQuiet(g);
        } else {
          sleepSync(200);
          tries--;
        }
        continue;
      }
      if (isDir(lockDir(res))) break;
    }
    return { code: 1, line: holderLine(res) };
  }

  const ticketFresh = (t) => now() - (mtime(t) ?? now()) <= 3 * poll + 30;

  return { D, poll, ofield, hbAge, isTask, isStale, holderLine, tryClaim, ticketFresh, lockDir };
}

function checkRes(res) {
  if (!/^[A-Za-z0-9._-]+$/.test(res || '')) {
    write(2, `bad resource name: ${res === undefined ? '' : res}\n`);
    throw new Exit(3);
  }
}

function cmdClaim(c, who, [res, why = '']) {
  checkRes(res);
  const qdir = path.join(c.D, 'queue', res);
  const q = [];
  for (const name of sortedNames(qdir)) {
    const t = path.join(qdir, name);
    if (isFile(t) && c.ticketFresh(t)) q.push(ticketWho(name));
  }
  if (q.length && c.ofield(res, 1) !== who) {
    write(1, `queued ${res}: ${q.join(' ')}; use wait\n`);
    return 1;
  }
  const r = c.tryClaim(res, why);
  write(1, r.line + '\n');
  return r.code;
}

function cmdBeat(c, who, [res]) {
  checkRes(res);
  if (c.ofield(res, 1) !== who) return 1;
  const t = new Date();
  try {
    fs.utimesSync(path.join(c.lockDir(res), 'owner'), t, t);
  } catch (e) {}
  return 0;
}

function cmdRelease(c, who, [res, flag]) {
  checkRes(res);
  if (!isDir(c.lockDir(res))) {
    write(1, `free ${res}\n`);
    return 0;
  }
  if (c.ofield(res, 1) === who) {
    fs.rmSync(c.lockDir(res), { recursive: true, force: true });
    write(1, `released ${res}\n`);
    return 0;
  }
  if (flag === '--force' && c.isTask(res)) {
    fs.appendFileSync(path.join(c.D, 'stale', 'force.log'), `${now()} ${who} forced release of ${res} held by ${c.ofield(res, 1)}\n`);
    fs.rmSync(c.lockDir(res), { recursive: true, force: true });
    write(1, `released ${res} (forced)\n`);
    return 0;
  }
  write(1, c.holderLine(res) + '\n');
  return 1;
}

function cmdWait(c, who, [res, why = '', timeoutArg]) {
  checkRes(res);
  const qdir = path.join(c.D, 'queue', res);
  fs.mkdirSync(qdir, { recursive: true });
  const ticket = `${nsnow()}-${who}`;
  const tpath = path.join(qdir, ticket);
  fs.writeFileSync(tpath, '');
  const rmTicket = () => fs.rmSync(tpath, { force: true });
  const onSignal = () => {
    try {
      rmTicket();
    } catch (e) {}
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const timeout = timeoutArg === undefined || timeoutArg === '' ? null : Number(timeoutArg);
  const start = now();

  return new Promise((resolve) => {
    const finish = (code) => {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      resolve(code);
    };
    const loop = () => {
      const t = new Date();
      try {
        fs.utimesSync(tpath, t, t);
      } catch (e) {}
      for (const name of sortedNames(qdir)) {
        const p = path.join(qdir, name);
        if (name !== ticket && isFile(p) && !c.ticketFresh(p)) fs.rmSync(p, { force: true });
      }
      if (sortedNames(qdir)[0] === ticket) {
        const r = c.tryClaim(res, why);
        if (r.code === 0) {
          rmTicket();
          write(1, r.line + '\n');
          return finish(0);
        }
      }
      if (timeout !== null && now() - start >= timeout) {
        rmTicket();
        return finish(2);
      }
      setTimeout(loop, c.poll * 1000);
    };
    loop();
  });
}

function cmdHello(c, who, [what = ''], cwd) {
  fs.writeFileSync(path.join(c.D, 'sessions', who), `${who} | ${what} | ${cwd} | ${stamp()}\n`);
  write(1, `hello ${who}\n`);
  return 0;
}

function cmdBye(c, who) {
  fs.rmSync(path.join(c.D, 'sessions', who), { force: true });
  const locks = path.join(c.D, 'locks');
  for (const r of sortedNames(locks)) {
    if (isDir(path.join(locks, r)) && c.ofield(r, 1) === who) {
      fs.rmSync(path.join(locks, r), { recursive: true, force: true });
    }
  }
  const queue = path.join(c.D, 'queue');
  for (const r of sortedNames(queue)) {
    const qd = path.join(queue, r);
    for (const name of sortedNames(qd)) {
      if (isFile(path.join(qd, name)) && ticketWho(name) === who) fs.rmSync(path.join(qd, name), { force: true });
    }
  }
  write(1, `bye ${who}\n`);
  return 0;
}

function statusLines(c) {
  const lines = [];
  const sessions = path.join(c.D, 'sessions');
  for (const name of sortedNames(sessions)) {
    if (!isFile(path.join(sessions, name))) continue;
    lines.push(...fs.readFileSync(path.join(sessions, name), 'utf8').replace(/\n$/, '').split('\n'));
  }
  const locks = path.join(c.D, 'locks');
  for (const r of sortedNames(locks)) {
    if (!isDir(path.join(locks, r))) continue;
    const cl = Number(c.ofield(r, 4)) || now();
    lines.push(`LOCK ${r} ${c.ofield(r, 1)} ${fmt(now() - cl)} ${fmt(c.hbAge(r))} ${c.ofield(r, 2)}${c.isStale(r) ? ' [STALE]' : ''}`);
  }
  const queue = path.join(c.D, 'queue');
  for (const r of sortedNames(queue)) {
    if (!isDir(path.join(queue, r))) continue;
    const names = sortedNames(path.join(queue, r)).map(ticketWho);
    if (names.length) lines.push(`QUEUE ${r}: ${names.join(', ')}`);
  }
  if (!lines.length) lines.push('empty');
  return lines;
}

function status(cwd = process.cwd()) {
  return statusLines(makeCtx(cwd, process.env, ''));
}

function cmdMultirepo(cwd, env, [arg]) {
  if (!['on', 'off', 'status'].includes(arg)) {
    write(1, HELP);
    return 3;
  }
  let file;
  try {
    if (arg === 'status') {
      const root = shared.mainRoot(cwd);
      file = ['.remontoire.json', path.join('.claude', 'remontoire.json')].map((f) => path.join(root, f)).find((f) => fs.existsSync(f));
      if (!file) throw new Error('no config: run /workflow-init');
    } else {
      file = shared.setMultiRepo(cwd, arg === 'on');
    }
  } catch (e) {
    write(2, e.message + '\n');
    return 1;
  }
  const dir = shared.sharedDir(env);
  const on = arg === 'status' ? shared.multiRepoOn(cwd) : arg === 'on';
  write(1, `multi-repo ${on ? 'on' : 'off'} (${file}; shared dir ${dir})\n`);
  const held = [];
  if (arg === 'on') {
    held.push(...sortedNames(path.join(coordDir(cwd, env), 'locks')).filter((r) => shared.isShared(r)));
  } else if (arg === 'off') {
    const locks = path.join(dir, 'locks');
    const prefix = shared.repoInfo(cwd).key + '--';
    for (const r of sortedNames(locks)) {
      let owner = '';
      try {
        owner = fs.readFileSync(path.join(locks, r, 'owner'), 'utf8').split(/\r?\n/)[0];
      } catch (e) {}
      if (owner.startsWith(prefix)) held.push(r);
    }
  }
  if (held.length) write(2, `warning: device locks held on the local board stay there until released: ${held.join(', ')}\n`);
  return 0;
}

async function main(argv) {
  const cmd = argv[0] === undefined ? '' : argv[0];
  const args = argv.slice(1);
  const cwd = process.cwd();
  const env = process.env;
  try {
    if (['help', '-h', '--help', ''].includes(cmd)) {
      write(1, HELP);
      return 0;
    }
    if (!['hello', 'bye', 'claim', 'beat', 'release', 'wait', 'status', 'multirepo'].includes(cmd)) {
      write(1, HELP);
      return 3;
    }
    if (cmd === 'multirepo') return cmdMultirepo(cwd, env, args);
    let D;
    try {
      D = coordDir(cwd, env);
    } catch (e) {
      write(2, 'not in a git repo and COORD_DIR unset\n');
      return 3;
    }
    let who = env.COORD_WHO;
    if (!who) {
      try {
        who = branch(cwd);
      } catch (e) {
        who = '';
      }
    }
    if (cmd !== 'status' && !env.COORD_WHO && (who === 'main' || who === 'master' || who === 'HEAD')) {
      write(2, `on ${who}: set a unique name, e.g. COORD_WHO=<tool>-<topic> rmt coord ${cmd} ...\n`);
      return 3;
    }
    who = sanitise(who || 'unknown');
    for (const d of ['sessions', 'locks', 'queue', 'stale']) fs.mkdirSync(path.join(D, d), { recursive: true });
    const c = makeCtx(cwd, env, who);
    switch (cmd) {
      case 'hello':
        return cmdHello(c, who, args, cwd);
      case 'bye':
        return cmdBye(c, who);
      case 'claim':
        return cmdClaim(c, who, args);
      case 'beat':
        return cmdBeat(c, who, args);
      case 'release':
        return cmdRelease(c, who, args);
      case 'wait':
        return await cmdWait(c, who, args);
      default:
        write(1, statusLines(c).join('\n') + '\n');
        return 0;
    }
  } catch (e) {
    if (e instanceof Exit) return e.code;
    throw e;
  }
}

module.exports = { coordDir, main, status };
