const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('./config');
const { git, commonDir, winPath } = require('./git');
const { bashShell, killTree } = require('./shell');
const ap = require('./autopilot');
const budget = require('./budget');
const coord = require('./coord');
const goal = require('./goal');
const shared = require('./shared');
const { usageState } = require('./usage');

function pendingTasks(t) {
  return Array.isArray(t)
    ? t.filter((x) => (!x || !x.status || x.status === 'running' || x.status === 'pending') && !(x && x.type === 'monitor' && /auto-armed on publish/.test(x.description || '')))
    : [];
}

function taskCount(t) {
  if (Array.isArray(t)) return pendingTasks(t).length;
  if (t && typeof t === 'object') return Object.keys(t).length;
  return Number(t) || 0;
}

function cronCount(t) {
  if (Array.isArray(t)) return t.length;
  if (t && typeof t === 'object') return Object.keys(t).length;
  return 0;
}

function readJsonObj(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (e) {
    return null;
  }
}

function resolveHook(kind, cwd = process.cwd(), env = process.env) {
  const envKey = kind === 'onNotify' ? 'RMT_ON_NOTIFY' : 'RMT_ON_STOP';
  const envVal = typeof env[envKey] === 'string' ? env[envKey].trim() : '';
  if (envVal) return { cmd: envVal, source: envKey };

  try {
    const mainRoot = shared.mainRoot(cwd);
    const local = readJsonObj(path.join(mainRoot, '.remontoire.local.json'));
    if (local && typeof local[kind] === 'string' && local[kind].trim()) {
      return { cmd: local[kind].trim(), source: '.remontoire.local.json' };
    }
  } catch (e) {}

  const home = env.HOME || env.USERPROFILE || os.homedir();
  const userCfg = readJsonObj(path.join(home, '.remontoire', 'config.json'));
  if (userCfg && typeof userCfg[kind] === 'string' && userCfg[kind].trim()) {
    return { cmd: userCfg[kind].trim(), source: '~/.remontoire/config.json' };
  }
  return null;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function claimSessionDedupe(kind, sid, reason, token, env) {
  if (!sid) return false;
  const dir = env.AUTOPILOT_DIR || ap.DIR;
  const ext = kind === 'onNotify' ? '.onnotify' : '.onstop';
  const file = path.join(dir, String(sid).replace(/[^\w-]/g, '') + ext);
  const map = readJsonObj(file) || {};
  if (map[reason] === token) return false;
  map[reason] = token;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(map));
  } catch (e) {}
  return true;
}

function claimRepoDedupe(kind, mainRoot, reason, token, env) {
  const cDir = coord.coordDir(mainRoot, env);
  fs.mkdirSync(cDir, { recursive: true });
  const base = kind === 'onNotify' ? 'onnotify' : 'onstop';
  const lockDir = path.join(cDir, base + '.lock');
  const stateFile = path.join(cDir, base + '.json');

  let locked = false;
  for (let i = 0; i < 40; i++) {
    try {
      fs.mkdirSync(lockDir);
      locked = true;
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') break;
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > 10000) {
          fs.rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch (e2) {}
      sleepSync(50);
    }
  }

  try {
    const map = readJsonObj(stateFile) || {};
    if (map[reason] === token) return false;
    map[reason] = token;
    fs.writeFileSync(stateFile, JSON.stringify(map));
    return true;
  } catch (e) {
    return false;
  } finally {
    if (locked) {
      try {
        fs.rmSync(lockDir, { recursive: true, force: true });
      } catch (e) {}
    }
  }
}

function claimDedupe(kind, cand, mainRoot, sid, env) {
  if (cand.scope === 'repo') return claimRepoDedupe(kind, mainRoot, cand.reason, cand.token, env);
  return claimSessionDedupe(kind, sid, cand.reason, cand.token, env);
}

function parseWorktrees(mainRoot) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.path) out.push(cur);
    cur = null;
  };
  for (const line of git(mainRoot, ['worktree', 'list', '--porcelain']).split(/\r?\n/)) {
    if (line.startsWith('worktree ')) cur = { path: line.slice(9).trim(), head: '', branch: null };
    else if (line.startsWith('HEAD ') && cur) cur.head = line.slice(5).trim();
    else if (line.startsWith('branch ') && cur) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (line.trim() === '') flush();
  }
  flush();
  return out;
}

function inspectRepoState(mainRoot, cwd, who, env = process.env) {
  let otherSessions = 0;
  try {
    const cDir = coord.coordDir(mainRoot, env);
    const limit = coord.staleSecs(mainRoot);
    const nowSec = Math.floor(Date.now() / 1000);
    const sessDir = path.join(cDir, 'sessions');
    if (fs.existsSync(sessDir)) {
      for (const name of fs.readdirSync(sessDir)) {
        if (name === who) continue;
        try {
          const st = fs.statSync(path.join(sessDir, name));
          if (st.isFile() && coord.staleHrs(nowSec - Math.floor(st.mtimeMs / 1000), limit) === null) otherSessions++;
        } catch (e) {}
      }
    }
    if (shared.multiRepoOn(mainRoot)) {
      const myKey = shared.repoInfo(mainRoot).key;
      for (const e of shared.entries(env)) {
        if (e.key === myKey && e.who === who) continue;
        if (coord.staleHrs(nowSec - Math.floor(Date.parse(e.at) / 1000), limit) === null) otherSessions++;
      }
    }
  } catch (e) {}

  let dirty = false;
  let unpushed = false;
  let gitCheckFailed = false;

  try {
    const wts = parseWorktrees(mainRoot);
    const hasOrigin = git(mainRoot, ['remote']).split(/\r?\n/).includes('origin');
    for (const wt of wts) {
      if (git(wt.path, ['status', '--porcelain']).length > 0) dirty = true;
      if (hasOrigin) {
        const ref = wt.branch ? 'refs/heads/' + wt.branch : wt.head;
        if (!ref) {
          gitCheckFailed = true;
        } else if (git(mainRoot, ['rev-list', '--count', ref, '--not', '--remotes=origin']) !== '0') {
          unpushed = true;
        }
      }
    }
  } catch (e) {
    gitCheckFailed = true;
  }

  return {
    otherSessions,
    dirty,
    unpushed,
    allCleanAndPushed: !gitCheckFailed && !dirty && !unpushed,
  };
}

function runHookCmd(cmd, hookEnv, cwd) {
  const timeoutMs = Number(hookEnv.RMT_NOTIFY_TIMEOUT_MS) || 30000;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, {
        cwd,
        env: hookEnv,
        shell: bashShell(),
        stdio: 'ignore',
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      return resolve();
    }
    let settled = false;
    const timer = setTimeout(() => {
      killTree(child);
      if (!settled) {
        settled = true;
        resolve();
      }
    }, timeoutMs);
    timer.unref();
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    child.on('error', done);
    child.on('exit', done);
  });
}

async function evaluateStop(input, { isAgy = false, env = process.env } = {}) {
  if (!input || input.agent_id) return;
  const cwd = winPath(isAgy ? (input.cwd || (input.workspacePaths && input.workspacePaths[0]) || process.cwd()) : (input.cwd || process.cwd()));
  const notifyCfg = resolveHook('onNotify', cwd, env);
  const stopCfg = resolveHook('onStop', cwd, env);
  if (!notifyCfg && !stopCfg) return;

  const loaded = loadConfig(cwd);
  if (!loaded.found) return;
  const mainRoot = path.dirname(commonDir(cwd));
  const sid = String((isAgy ? input.conversationId : input.session_id) || '').replace(/[^\w-]/g, '');

  const candidates = [];
  try {
    const statusPath = path.join(mainRoot, loaded.config.state.status);
    if (fs.existsSync(statusPath)) {
      const content = fs.readFileSync(statusPath, 'utf8');
      const line1 = (content.split(/\r?\n/)[0] || '').trim();
      const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
      if (line1 === 'BLOCKED') candidates.push({ scope: 'repo', reason: 'blocked', token: 'BLOCKED:' + hash });
      else if (line1 === 'ALL_DONE') candidates.push({ scope: 'repo', reason: 'all_done', token: 'ALL_DONE:' + hash });
    }
  } catch (e) {}

  if (!isAgy && sid) {
    try {
      const b = await budget.state(cwd, sid);
      if (b.level === 'spent') candidates.push({ scope: 'session', reason: 'budget', token: 'spent:' + b.limit });
    } catch (e) {}
    try {
      if (ap.isOn(sid)) {
        const s = await usageState();
        if (s.data && ap.pct(s.data.seven_day) >= ap.limits(cwd).limit7d) {
          candidates.push({ scope: 'session', reason: 'weekly', token: 'weekly:' + (s.data.seven_day.resets_at || 'hit') });
        }
      }
    } catch (e) {}
  }

  if (sid) {
    try {
      const g = goal.readGoal(sid);
      if (g && g.doneAt) candidates.push({ scope: 'session', reason: 'goal', token: String(g.doneAt) });
    } catch (e) {}
  }

  if (!candidates.length) return;

  const effEnv = sid && !env.RMT_SESSION_ID ? { ...env, RMT_SESSION_ID: sid } : env;
  const who = String(coord.resolveWho(cwd, effEnv) || 'unknown').replace(/[^A-Za-z0-9._-]/g, '-');
  const repoState = inspectRepoState(mainRoot, cwd, who, env);

  if (notifyCfg) {
    const picked = candidates.find((c) => claimDedupe('onNotify', c, mainRoot, sid, env));
    if (picked) {
      await runHookCmd(
        notifyCfg.cmd,
        {
          ...env,
          RMT_STOP_REASON: picked.reason,
          RMT_REPO: mainRoot,
          RMT_SESSION_ID: sid,
          RMT_DIRTY: repoState.dirty ? '1' : '0',
          RMT_OTHER_SESSIONS: String(repoState.otherSessions),
        },
        mainRoot
      );
    }
  }

  if (stopCfg) {
    const idle = isAgy ? input.fullyIdle !== false : taskCount(input.background_tasks) + cronCount(input.session_crons) === 0;
    if (idle && repoState.otherSessions === 0 && repoState.allCleanAndPushed) {
      const picked = candidates.find((c) => claimDedupe('onStop', c, mainRoot, sid, env));
      if (picked) {
        await runHookCmd(
          stopCfg.cmd,
          {
            ...env,
            RMT_STOP_REASON: picked.reason,
            RMT_REPO: mainRoot,
            RMT_SESSION_ID: sid,
          },
          mainRoot
        );
      }
    }
  }
}

async function fireByebye(cwd, b, env = process.env) {
  const notifyCfg = resolveHook('onNotify', cwd, env);
  const stopCfg = resolveHook('onStop', cwd, env);
  if (!notifyCfg && !stopCfg) return;

  const mainRoot = path.dirname(commonDir(cwd));
  const sid = String(ap.sessionId(env) || '').replace(/[^\w-]/g, '');
  const effEnv = sid && !env.RMT_SESSION_ID ? { ...env, RMT_SESSION_ID: sid } : env;
  const who = String(coord.resolveWho(cwd, effEnv) || 'unknown').replace(/[^A-Za-z0-9._-]/g, '-');
  const repoState = inspectRepoState(mainRoot, cwd, who, env);
  const cand = { scope: 'repo', reason: 'byebye', token: String(b.id) };

  if (notifyCfg && claimDedupe('onNotify', cand, mainRoot, sid, env)) {
    await runHookCmd(
      notifyCfg.cmd,
      {
        ...env,
        RMT_STOP_REASON: 'byebye',
        RMT_REPO: mainRoot,
        RMT_SESSION_ID: sid,
        RMT_DIRTY: repoState.dirty ? '1' : '0',
        RMT_OTHER_SESSIONS: String(repoState.otherSessions),
      },
      mainRoot
    );
  }

  if (stopCfg && repoState.allCleanAndPushed && claimDedupe('onStop', cand, mainRoot, sid, env)) {
    await runHookCmd(
      stopCfg.cmd,
      {
        ...env,
        RMT_STOP_REASON: 'byebye',
        RMT_REPO: mainRoot,
        RMT_SESSION_ID: sid,
      },
      mainRoot
    );
  }
}

module.exports = { pendingTasks, taskCount, cronCount, resolveHook, inspectRepoState, evaluateStop, fireByebye };
