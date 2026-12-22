const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig } = require('./config');
const { commonDir, branch, winPath } = require('./git');
const { parseTaskRef, findLine, slugifyTask, lockNameFor, canonTaskId } = require('./plan');
const coord = require('./coord');
const ap = require('./autopilot');
const goal = require('./goal');

const USAGE = 'Usage: rmt start <task-id> [--branch <name>] [--check <cmd> | --no-check]';

function parseArgs(argv) {
  let branchOpt;
  let checkOpt;
  let noCheck = false;
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-check') {
      noCheck = true;
    } else if (a === '--branch' || a.startsWith('--branch=')) {
      const v = a === '--branch' ? argv[++i] : a.slice(9);
      if (v === undefined || v === '') return { err: 'missing value for --branch' };
      branchOpt = v;
    } else if (a === '--check' || a.startsWith('--check=')) {
      const v = a === '--check' ? argv[++i] : a.slice(8);
      if (v === undefined) return { err: 'missing value for --check' };
      checkOpt = v;
    } else if (a.startsWith('-')) {
      return { err: 'unknown flag: ' + a };
    } else {
      pos.push(a);
    }
  }
  if (checkOpt !== undefined && noCheck) return { err: '--check and --no-check are mutually exclusive' };
  if (pos.length !== 1) return { err: pos.length ? 'unexpected argument: ' + pos[1] : 'missing <task-id>' };
  return { taskArg: pos[0], branchOpt, checkOpt, noCheck };
}

function hasLiveSession(cDir, mainRoot) {
  const sessDir = path.join(cDir, 'sessions');
  let names = [];
  try {
    names = fs.readdirSync(sessDir);
  } catch (e) {
    return false;
  }
  const limit = coord.staleSecs(mainRoot);
  const nowSec = Math.floor(Date.now() / 1000);
  for (const name of names) {
    const p = path.join(sessDir, name);
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      if (coord.staleHrs(nowSec - Math.floor(st.mtimeMs / 1000), limit) === null) return true;
    } catch (e) {}
  }
  return false;
}

function refExists(repoRoot, fullRef) {
  return spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', fullRef], { stdio: 'ignore' }).status === 0;
}

async function main(argv) {
  const cwd = winPath(process.cwd());
  const loaded = loadConfig(cwd);
  if (!loaded.root) {
    console.error('rmt start: not inside a git repository');
    return 3;
  }
  const parsed = parseArgs(argv);
  if (parsed.err) {
    console.error('rmt start: ' + parsed.err);
    console.error(USAGE);
    return 2;
  }
  const { config } = loaded;
  const mainRoot = path.dirname(commonDir(cwd));
  const planPath = path.join(mainRoot, config.state.plan);
  if (!fs.existsSync(planPath)) {
    console.error('rmt start: missing ' + config.state.plan);
    return 1;
  }
  const planText = fs.readFileSync(planPath, 'utf8');
  const ref = parseTaskRef(parsed.taskArg);
  const f = ref && findLine(planText, ref);
  if (!f) {
    console.error('rmt start: task not found in ' + config.state.plan + ': ' + parsed.taskArg);
    return 1;
  }
  if (f.ticked) {
    console.error('rmt start: task already completed in ' + config.state.plan + ': ' + f.text);
    return 1;
  }

  const dirName = slugifyTask(ref, f.text);
  const wtPath = path.join(mainRoot, config.git.worktreeDir, dirName);
  const relWtPath = config.git.worktreeDir.replace(/\\/g, '/') + '/' + dirName;
  const effectivePrefix = config.git.branchPrefix !== '' ? config.git.branchPrefix : config.git.mode === 'gitflow' ? 'feature/' : 'feat/';
  const br = parsed.branchOpt || effectivePrefix + dirName;

  if (!refExists(mainRoot, 'refs/heads/' + config.git.base)) {
    console.error('rmt start: base branch ' + config.git.base + ' does not exist');
    return 1;
  }
  if (fs.existsSync(wtPath)) {
    console.error('rmt start: worktree already exists: ' + relWtPath);
    return 1;
  }
  if (refExists(mainRoot, 'refs/heads/' + br)) {
    console.error('rmt start: branch already exists: ' + br);
    return 1;
  }

  let cDir = null;
  try {
    cDir = coord.coordDir(mainRoot);
  } catch (e) {}
  const coordActive = config.coord.enabled === true || (cDir && hasLiveSession(cDir, mainRoot));
  const lockName = lockNameFor(ref);
  let coordEnv = { ...process.env };
  let saidHello = false;
  let claimed = false;

  if (coordActive) {
    const pin = coord.readPin(mainRoot, coordEnv);
    const hasLivePin = !!(pin && cDir && fs.existsSync(path.join(cDir, 'sessions', pin)));
    if (!coordEnv.COORD_WHO && !hasLivePin) {
      coordEnv.COORD_WHO = br.replace(/[^A-Za-z0-9._-]/g, '-');
      const helloRc = await coord.run(['hello', canonTaskId(ref) + ': ' + f.text.slice(0, 80)], { cwd: mainRoot, env: coordEnv, quiet: true });
      if (helloRc === 0) saidHello = true;
    }
    const claimRc = await coord.run(['claim', lockName, f.text.slice(0, 80)], { cwd: mainRoot, env: coordEnv, quiet: true });
    if (claimRc !== 0) {
      if (saidHello) await coord.run(['bye'], { cwd: mainRoot, env: coordEnv, quiet: true });
      console.error(claimRc === 1 ? 'rmt start: task lock ' + lockName + ' is already held' : 'rmt start: failed to claim task lock ' + lockName + ' (exit ' + claimRc + ')');
      return 1;
    }
    claimed = true;
  }

  let wtRes;
  try {
    fs.mkdirSync(path.dirname(wtPath), { recursive: true });
    wtRes = spawnSync('git', ['-C', mainRoot, 'worktree', 'add', wtPath, '-b', br, config.git.base], { encoding: 'utf8' });
  } catch (e) {
    wtRes = { error: e, status: 1, stderr: e.message };
  }
  if (wtRes.error || wtRes.status !== 0) {
    if (claimed) await coord.run(['release', lockName], { cwd: mainRoot, env: coordEnv, quiet: true });
    if (saidHello) await coord.run(['bye'], { cwd: mainRoot, env: coordEnv, quiet: true });
    const msg = (wtRes.stderr || (wtRes.error && wtRes.error.message) || 'unknown error').trim();
    console.error('rmt start: git worktree add failed: ' + msg);
    return 1;
  }

  const sid = ap.sessionId();
  let goalSet = null;
  if (sid) {
    const checkVal = parsed.noCheck ? null : parsed.checkOpt !== undefined ? parsed.checkOpt : config.goal.check || null;
    goalSet = { text: f.text, task: canonTaskId(ref), check: checkVal, setAt: new Date().toISOString(), doneAt: null, worktree: wtPath };
    goal.writeGoal(sid, goalSet);
  }

  console.log('worktree ' + relWtPath + ' (branch ' + br + ' from ' + config.git.base + ')');
  if (claimed) console.log('claimed ' + lockName);
  if (goalSet) console.log('goal: ' + goalSet.text + (goalSet.check ? ' [check: ' + goalSet.check + ']' : ''));
  return 0;
}

module.exports = { main };
