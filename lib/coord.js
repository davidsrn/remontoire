const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { commonDir, branch } = require('./git');
const shared = require('./shared');
const { loadConfig, DEFAULTS } = require('./config');
const { match } = require('./glob');
const { sessionId } = require('./autopilot');
const { bashShell, killTree } = require('./shell');

const HELP = `rmt coord <cmd>   state: $COORD_DIR or <main checkout>/.coord ; who: $COORD_WHO, else the name this session said hello with, else branch (required on main)
  hello "<what>"            register this session
  bye                       drop session, locks and tickets of this who
  claim <res> "<why>"       take lock (exit 1 if held; same owner = beat)
  beat <res>                heartbeat (device locks expire 15 min without one)
  release <res> [--force]   release; --force only for task-*
  wait <res> "<why>" [s]    FIFO queue, prints claimed when acquired; exit 2 on timeout
  with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...>   hold lock around command (exit 64 usage, 124 timeout, 125 held/blocked)
  status                    sessions, LOCK and QUEUE lines
  prune                     drop stale sessions (no activity for coord.staleHours) with their locks and tickets, and locks with no session and no beat for coord.staleHours
  multirepo on|off|status   share device locks with other opted-in repos on this machine
res: task-<M> (never expires) or phone, watch, emu-5554 (15 min TTL)
env: COORD_TTL (s), COORD_POLL (s, default 10), COORD_KILL_GRACE_MS (ms, default 2000), COORD_WHO, COORD_DIR
`;

const HEARTBEAT_SECS = 60;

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

function stamp(d = new Date()) {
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

function pinFile(D, env) {
  const sid = sessionId(env);
  return sid ? path.join(D, 'sids', String(sid).replace(/[^\w-]/g, '-')) : null;
}

function readPin(cwd = process.cwd(), env = process.env) {
  try {
    const f = pinFile(coordDir(cwd, env), env);
    return f ? fs.readFileSync(f, 'utf8').trim() : '';
  } catch (e) {
    return '';
  }
}

function resolveWho(cwd = process.cwd(), env = process.env) {
  if (env.COORD_WHO) return env.COORD_WHO;
  const pin = readPin(cwd, env);
  if (pin) return pin;
  try {
    return branch(cwd);
  } catch (e) {
    return '';
  }
}

function staleSecs(cwd) {
  let h = DEFAULTS.coord.staleHours;
  try {
    h = loadConfig(shared.mainRoot(cwd)).config.coord.staleHours;
  } catch (e) {}
  return h * 3600;
}

function staleHrs(age, limit) {
  return limit > 0 && age > limit ? Math.floor(age / 3600) : null;
}

function makeCtx(cwd, env, who, D = coordDir(cwd, env), show = (x) => x) {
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
  let ttlMap = null;
  const lockTtl = (res) => {
    if (!ttlMap) {
      ttlMap = {};
      try {
        ttlMap = loadConfig(shared.mainRoot(cwd)).config.coord.locks.ttl;
      } catch (e) {}
    }
    const g = Object.keys(ttlMap).find((k) => typeof ttlMap[k] === 'number' && match(k, res));
    if (g !== undefined) return ttlMap[g];
    return isTask(res) ? 0 : ttl;
  };
  const isStale = (res) => {
    const stored = ofield(res, 5);
    const t = stored === '' || !Number.isFinite(Number(stored)) ? (isTask(res) ? 0 : ttl) : Number(stored);
    return t > 0 && hbAge(res) > t;
  };

  function writeOwner(res, why) {
    fs.writeFileSync(ownerPath(res), `${who}\n${why}\n${cwd}\n${now()}\n${lockTtl(res)}\n`);
  }

  function holderLine(res) {
    const cl = Number(ofield(res, 4)) || now();
    return `held ${res} by ${ofield(res, 1) ? show(ofield(res, 1)) : '?'} for ${fmt(now() - cl)} (${ofield(res, 2)})`;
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

  return { D, poll, ofield, hbAge, isTask, isStale, holderLine, tryClaim, ticketFresh, lockDir, lockTtl };
}

function checkRes(res) {
  if (!/^[A-Za-z0-9._-]+$/.test(res || '')) {
    write(2, `bad resource name: ${res === undefined ? '' : res}\n`);
    throw new Exit(3);
  }
}

function cmdClaim(c, who, [res, why = ''], { quiet = false } = {}) {
  checkRes(res);
  const qdir = path.join(c.D, 'queue', res);
  const q = [];
  for (const name of sortedNames(qdir)) {
    const t = path.join(qdir, name);
    if (isFile(t) && c.ticketFresh(t)) q.push(ticketWho(name));
  }
  if (q.length && c.ofield(res, 1) !== who) {
    if (!quiet) write(1, `queued ${res}: ${q.join(' ')}; use wait\n`);
    return 1;
  }
  const r = c.tryClaim(res, why);
  if (!quiet) write(1, r.line + '\n');
  return r.code;
}

function cmdBeat(c, who, [res], { quiet = false } = {}) {
  checkRes(res);
  if (c.ofield(res, 1) !== who) {
    if (!quiet) write(2, isDir(c.lockDir(res)) ? `${res} held by ${c.ofield(res, 1)}, not ${who} (set COORD_WHO or run rmt coord hello to keep one name across worktrees)\n` : `${res} not held\n`);
    return 1;
  }
  const t = new Date();
  try {
    fs.utimesSync(path.join(c.lockDir(res), 'owner'), t, t);
  } catch (e) {}
  return 0;
}

function cmdRelease(c, who, [res, flag], { quiet = false } = {}) {
  checkRes(res);
  if (!isDir(c.lockDir(res))) {
    if (!quiet) write(1, `free ${res}\n`);
    return 0;
  }
  if (c.ofield(res, 1) === who) {
    fs.rmSync(c.lockDir(res), { recursive: true, force: true });
    if (!quiet) write(1, `released ${res}\n`);
    return 0;
  }
  if (flag === '--force' && c.isTask(res)) {
    fs.appendFileSync(path.join(c.D, 'stale', 'force.log'), `${now()} ${who} forced release of ${res} held by ${c.ofield(res, 1)}\n`);
    fs.rmSync(c.lockDir(res), { recursive: true, force: true });
    if (!quiet) write(1, `released ${res} (forced)\n`);
    return 0;
  }
  if (!quiet) write(1, c.holderLine(res) + '\n');
  return 1;
}

function cmdWait(c, who, [res, why = '', timeoutArg], { quiet = false } = {}) {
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
          if (!quiet) write(1, r.line + '\n');
          return finish(0);
        }
      }
      if (timeout !== null && now() - start >= timeout) {
        rmTicket();
        return finish(2);
      }
      const waitMs = timeout === null ? c.poll * 1000 : Math.min(c.poll, Math.max(1, timeout - (now() - start))) * 1000;
      setTimeout(loop, waitMs);
    };
    loop();
  });
}

function shellJoin(args) {
  if (args.length === 1) return args[0];
  return args.map((a) => (/^$|[\s"'\\$`!;&|<>()?*[\]{}]/.test(a) ? "'" + a.replace(/'/g, "'\\''") + "'" : a)).join(' ');
}

function exitCodeFor(code, signal) {
  if (code !== null && code !== undefined) return code;
  const num = signal && os.constants && os.constants.signals && os.constants.signals[signal];
  return num ? 128 + num : 1;
}

function parseWithArgs(args) {
  const bad = (msg) => {
    write(2, `[rmt coord with] ${msg}\n`);
    return null;
  };
  const sep = args.indexOf('--');
  if (sep === -1) return bad('missing -- separator');
  const head = args.slice(0, sep);
  const tail = args.slice(sep + 1);
  if (tail.length === 0) return bad('missing command after --');
  let waitSec = 900;
  let sawWait = false;
  let noWait = false;
  const pos = [];
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === '--no-wait') {
      noWait = true;
    } else if (a === '--wait' || a.startsWith('--wait=')) {
      const raw = a === '--wait' ? head[++i] : a.slice(7);
      if (raw === undefined) return bad('missing value for --wait');
      const v = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(v) || v < 0) return bad(`invalid --wait value: ${raw}`);
      waitSec = v;
      sawWait = true;
    } else if (a.startsWith('-')) {
      return bad(`unknown flag: ${a}`);
    } else {
      pos.push(a);
    }
  }
  if (sawWait && noWait) return bad('--wait and --no-wait are mutually exclusive');
  if (pos.length === 0) return bad('missing resource name');
  if (pos.length > 2) return bad(`unexpected argument: ${pos[2]}`);
  const res = pos[0];
  const why = pos[1] === undefined ? '' : pos[1];
  if (!/^[A-Za-z0-9._-]+$/.test(res || '')) return bad(`bad resource name: ${res}`);
  return { res, why, waitSec, noWait, tail };
}

async function cmdWith(c, who, pick, cwd, on, args) {
  const parsed = parseWithArgs(args);
  if (!parsed) return 64;
  const { res, why, waitSec, noWait, tail } = parsed;
  const [targetCtx, targetWho] = pick(res);
  if (noWait) {
    const rc = cmdClaim(targetCtx, targetWho, [res, why], { quiet: true });
    if (rc !== 0) {
      write(2, `[rmt coord with] ${isDir(targetCtx.lockDir(res)) ? targetCtx.holderLine(res) : `queued ${res}`}\n`);
      return 125;
    }
  } else {
    const rc = await cmdWait(targetCtx, targetWho, [res, why, String(waitSec)], { quiet: true });
    if (rc === 2) {
      write(2, `[rmt coord with] timed out after ${waitSec}s waiting for ${res}\n`);
      return 124;
    }
  }
  const stored = targetCtx.ofield(res, 5);
  const ttl = stored === '' || !Number.isFinite(Number(stored)) ? targetCtx.lockTtl(res) : Number(stored);
  let hb = null;
  let beatWarned = false;
  if (Number.isFinite(ttl) && ttl > 0) {
    const intervalMs = Math.min(Math.max(1000, Math.floor((ttl * 1000) / 3)), 300000);
    hb = setInterval(() => {
      touchSession(c, who, cwd, on);
      const rc = cmdBeat(targetCtx, targetWho, [res], { quiet: true });
      if (rc !== 0 && !beatWarned) {
        beatWarned = true;
        write(2, `[rmt coord with] warning: heartbeat failed for ${res} (${isDir(targetCtx.lockDir(res)) ? 'held by ' + (targetCtx.ofield(res, 1) || '?') : 'lock lost'})\n`);
      }
    }, intervalMs);
    hb.unref();
  }
  return new Promise((resolve) => {
    let settled = false;
    let sigTimer = null;
    let child;
    const releaseLock = () => cmdRelease(targetCtx, targetWho, [res], { quiet: true });
    const cleanup = () => {
      if (hb) clearInterval(hb);
      if (sigTimer) clearTimeout(sigTimer);
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    };
    const finish = (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      releaseLock();
      resolve(code);
    };
    const onSig = (sig, exitCode) => {
      if (settled) return;
      if (process.platform === 'win32') {
        settled = true;
        cleanup();
        if (child) killTree(child);
        releaseLock();
        process.exit(exitCode);
      }
      if (sigTimer) {
        if (child) killTree(child);
        return finish(exitCode);
      }
      if (sig !== 'SIGINT') {
        try {
          if (child) child.kill(sig);
        } catch (e) {}
      }
      const graceMs = Number(process.env.COORD_KILL_GRACE_MS) || 2000;
      sigTimer = setTimeout(() => {
        if (child) killTree(child);
        finish(exitCode);
      }, graceMs);
      sigTimer.unref();
    };
    const onSigint = () => onSig('SIGINT', 130);
    const onSigterm = () => onSig('SIGTERM', 143);
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    try {
      child = spawn(shellJoin(tail), { cwd, shell: bashShell(), stdio: 'inherit', windowsHide: true });
    } catch (e) {
      write(2, `[rmt coord with] ${e.message}\n`);
      return finish(125);
    }
    child.on('error', (e) => {
      write(2, `[rmt coord with] ${e.message}\n`);
      finish(125);
    });
    child.on('exit', (code, signal) => finish(exitCodeFor(code, signal)));
  });
}

function cmdHello(c, who, [what = ''], cwd, env, { quiet = false } = {}) {
  fs.writeFileSync(path.join(c.D, 'sessions', who), `${who} | ${what} | ${cwd} | ${stamp()}\n`);
  const pin = pinFile(c.D, env);
  if (pin) {
    const held = readPin(cwd, env);
    if (!held || !isFile(path.join(c.D, 'sessions', held))) {
      fs.mkdirSync(path.dirname(pin), { recursive: true });
      fs.writeFileSync(pin, who + '\n');
    }
  }
  if (!quiet) write(1, `hello ${who}\n`);
  return 0;
}

function sweep(c, who) {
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
}

function cmdBye(c, who, sc, qwho, cwd, env, { quiet = false } = {}) {
  fs.rmSync(path.join(c.D, 'sessions', who), { force: true });
  const pin = pinFile(c.D, env);
  if (pin && readPin(cwd, env) === who) fs.rmSync(pin, { force: true });
  sweep(c, who);
  if (sc && isDir(sc.D)) {
    shared.unregister(cwd, who, env);
    sweep(sc, qwho);
  }
  if (!quiet) write(1, `bye ${who}\n`);
  return 0;
}

function sessionAge(c, who, json) {
  if (!who) return null;
  const f = path.join(c.D, 'sessions', json ? who + '.json' : who);
  let m = null;
  if (json) {
    try {
      m = Math.floor(Date.parse(JSON.parse(fs.readFileSync(f, 'utf8')).at) / 1000);
    } catch (e) {}
  } else {
    m = mtime(f);
  }
  return m === null || !Number.isFinite(m) ? null : now() - m;
}

function ownerStaleHrs(c, r, limit, json) {
  const a = sessionAge(c, c.ofield(r, 1), json);
  return staleHrs(a === null ? c.hbAge(r) : a, limit);
}

function boardLines(c, owner, limit, json) {
  const lines = [];
  const locks = path.join(c.D, 'locks');
  for (const r of sortedNames(locks)) {
    if (!isDir(path.join(locks, r))) continue;
    const cl = Number(c.ofield(r, 4)) || now();
    const h = ownerStaleHrs(c, r, limit, json);
    const mark = c.isStale(r) ? ' [STALE]' : h !== null ? ` [STALE ${h}h]` : '';
    lines.push(`LOCK ${r} ${owner(c.ofield(r, 1))} ${fmt(now() - cl)} ${fmt(c.hbAge(r))} ${c.ofield(r, 2)}${mark}`);
  }
  const queue = path.join(c.D, 'queue');
  for (const r of sortedNames(queue)) {
    if (!isDir(path.join(queue, r))) continue;
    const names = sortedNames(path.join(queue, r)).map(ticketWho).map(owner);
    if (names.length) lines.push(`QUEUE ${r}: ${names.join(', ')}`);
  }
  return lines;
}

function statusLines(c, sc, cwd) {
  const lines = [];
  const limit = staleSecs(cwd);
  const sessions = path.join(c.D, 'sessions');
  for (const name of sortedNames(sessions)) {
    if (!isFile(path.join(sessions, name))) continue;
    const ls = fs.readFileSync(path.join(sessions, name), 'utf8').replace(/\n$/, '').split('\n');
    const h = staleHrs(now() - (mtime(path.join(sessions, name)) ?? now()), limit);
    if (h !== null) ls[ls.length - 1] += ` [STALE ${h}h]`;
    lines.push(...ls);
  }
  lines.push(...boardLines(c, (w) => w, limit, false));
  if (sc) {
    lines.push(...boardLines(sc, shared.display, limit, true));
    const key = shared.repoInfo(cwd).key;
    for (const e of shared.entries()) {
      if (e.key === key) continue;
      const h = staleHrs(now() - Math.floor(Date.parse(e.at) / 1000), limit);
      lines.push(`${e.name}/${e.who} | ${e.what} | ${e.cwd} | ${stamp(new Date(e.at))}${h !== null ? ` [STALE ${h}h]` : ''}`);
    }
  }
  if (!lines.length) lines.push('empty');
  return lines;
}

function status(cwd = process.cwd()) {
  const env = process.env;
  const sc = shared.multiRepoOn(cwd) ? makeCtx(cwd, env, '', shared.sharedDir(env)) : null;
  return statusLines(makeCtx(cwd, env, ''), sc, cwd);
}

function touchSession(c, who, cwd, on, env = process.env) {
  const t = new Date();
  try {
    fs.utimesSync(path.join(c.D, 'sessions', who), t, t);
  } catch (e) {}
  if (on) shared.touch(cwd, who, env);
}

function heartbeat(cwd, sid) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: sid };
  const who = readPin(cwd, env);
  if (!who) return;
  const c = makeCtx(cwd, env, who);
  const m = mtime(path.join(c.D, 'sessions', who));
  if (m === null || now() - m < HEARTBEAT_SECS) return;
  touchSession(c, who, cwd, shared.multiRepoOn(cwd), env);
}

function cmdPrune(c, cwd, env) {
  const done = pruneAll(c, cwd, env);
  write(1, done.length ? done.map((w) => 'pruned ' + w + '\n').join('') : 'pruned nothing\n');
  return 0;
}

function prune(cwd = process.cwd(), env = process.env) {
  return pruneAll(makeCtx(cwd, env, ''), cwd, env);
}

function pruneAll(c, cwd, env) {
  const limit = staleSecs(cwd);
  const sdir = shared.sharedDir(env);
  const sc = isDir(sdir) ? makeCtx(cwd, env, '', sdir) : null;
  const key = shared.repoInfo(cwd).key;
  const done = [];
  const sessions = path.join(c.D, 'sessions');
  for (const name of sortedNames(sessions)) {
    const f = path.join(sessions, name);
    if (!isFile(f) || staleHrs(now() - (mtime(f) ?? now()), limit) === null) continue;
    fs.rmSync(f, { force: true });
    sweep(c, name);
    if (sc) {
      shared.unregister(cwd, name);
      sweep(sc, shared.qualify(cwd, name));
    }
    done.push(name);
  }
  const sids = path.join(c.D, 'sids');
  for (const name of sortedNames(sids)) {
    const f = path.join(sids, name);
    if (!isFile(f)) continue;
    let pinned = '';
    try {
      pinned = fs.readFileSync(f, 'utf8').trim();
    } catch (e) {}
    if (!pinned || !isFile(path.join(sessions, pinned))) fs.rmSync(f, { force: true });
  }
  if (sc) {
    for (const e of shared.entries(env)) {
      if (staleHrs(now() - Math.floor(Date.parse(e.at) / 1000), limit) === null) continue;
      const q = e.key + '--' + e.who;
      fs.rmSync(path.join(sdir, 'sessions', q + '.json'), { force: true });
      sweep(sc, q);
      done.push(e.key === key ? e.who : e.name + '/' + e.who);
    }
  }
  const orphans = (ctx, json, show) => {
    const locks = path.join(ctx.D, 'locks');
    for (const r of sortedNames(locks)) {
      if (!isDir(path.join(locks, r))) continue;
      const o = ctx.ofield(r, 1);
      if (sessionAge(ctx, o, json) !== null || staleHrs(ctx.hbAge(r), limit) === null) continue;
      fs.rmSync(path.join(locks, r), { recursive: true, force: true });
      done.push(`lock ${r} (${o ? show(o) : '?'})`);
    }
  };
  orphans(c, false, (w) => w);
  if (sc) orphans(sc, true, shared.display);
  return done;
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
    held.push(...sortedNames(path.join(coordDir(cwd, env), 'locks')).filter((r) => shared.isShared(r, cwd)));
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

async function run(argv, { cwd = process.cwd(), env = process.env, quiet = false } = {}) {
  const cmd = argv[0] === undefined ? '' : argv[0];
  const args = argv.slice(1);
  try {
    if (['help', '-h', '--help', ''].includes(cmd)) {
      if (!quiet) write(1, HELP);
      return 0;
    }
    if (!['hello', 'bye', 'claim', 'beat', 'release', 'wait', 'with', 'status', 'prune', 'multirepo'].includes(cmd)) {
      if (!quiet) write(1, HELP);
      return 3;
    }
    if (cmd === 'multirepo') return cmdMultirepo(cwd, env, args);
    let D;
    try {
      D = coordDir(cwd, env);
    } catch (e) {
      if (!quiet) write(2, 'not in a git repo and COORD_DIR unset\n');
      return 3;
    }
    let who = resolveWho(cwd, env);
    if (cmd !== 'status' && cmd !== 'prune' && !env.COORD_WHO && !readPin(cwd, env) && (who === 'main' || who === 'master' || who === 'HEAD')) {
      const prefix = cmd === 'with' ? '[rmt coord with] ' : '';
      if (!quiet) write(2, `${prefix}on ${who}: set a unique name, e.g. COORD_WHO=<tool>-<topic> rmt coord ${cmd} ...\n`);
      return cmd === 'with' ? 125 : 3;
    }
    who = sanitise(who || 'unknown');
    for (const d of ['sessions', 'locks', 'queue', 'stale']) fs.mkdirSync(path.join(D, d), { recursive: true });
    const c = makeCtx(cwd, env, who, D);
    const on = shared.multiRepoOn(cwd);
    let sc = null;
    let qwho = who;
    if (on || cmd === 'bye') {
      try {
        qwho = shared.qualify(cwd, who);
        sc = makeCtx(cwd, env, qwho, shared.sharedDir(env), shared.display);
      } catch (e) {}
    }
    if (on && sc && cmd !== 'status' && cmd !== 'bye') {
      for (const d of ['sessions', 'locks', 'queue', 'stale']) fs.mkdirSync(path.join(sc.D, d), { recursive: true });
    }
    const pick = (res) => {
      if (!on || !sc || typeof res !== 'string' || !shared.isShared(res, cwd)) return [c, who];
      if (cmd !== 'claim' && cmd !== 'wait' && cmd !== 'with' && sc.ofield(res, 1) !== qwho && c.ofield(res, 1) === who) return [c, who];
      return [sc, qwho];
    };
    const q = { quiet };
    switch (cmd) {
      case 'hello':
        if (on) shared.register(cwd, who, args[0] === undefined ? '' : args[0], env);
        return cmdHello(c, who, args, cwd, env, q);
      case 'bye':
        return cmdBye(c, who, sc, qwho, cwd, env, q);
      case 'claim':
        touchSession(c, who, cwd, on, env);
        return cmdClaim(...pick(args[0]), args, q);
      case 'beat':
        touchSession(c, who, cwd, on, env);
        return cmdBeat(...pick(args[0]), args, q);
      case 'release':
        return cmdRelease(...pick(args[0]), args, q);
      case 'wait': {
        const rc = await cmdWait(...pick(args[0]), args, q);
        touchSession(c, who, cwd, on, env);
        return rc;
      }
      case 'with':
        touchSession(c, who, cwd, on, env);
        return await cmdWith(c, who, pick, cwd, on, args);
      case 'prune':
        return cmdPrune(c, cwd, env);
      default:
        if (!quiet) write(1, statusLines(c, on ? makeCtx(cwd, env, '', shared.sharedDir(env)) : null, cwd).join('\n') + '\n');
        return 0;
    }
  } catch (e) {
    if (e instanceof Exit) return e.code;
    throw e;
  }
}

async function main(argv) {
  return run(argv);
}

module.exports = { coordDir, resolveWho, readPin, run, main, status, prune, heartbeat, staleSecs, staleHrs, exitCodeFor };
