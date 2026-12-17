const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig } = require('./config');
const { git, commonDir, branch, winPath } = require('./git');
const { match } = require('./glob');
const coord = require('./coord');
const { parseTaskRef, findLines, canonTaskId } = require('./plan');
const { isGitIgnored, targetRootFor } = require('./statusfile');

const USAGE = 'Usage: rmt plan tick <id> [--note "<text>"] [--no-commit]';

function parseArgs(argv) {
  let note;
  let noCommit = false;
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-commit') {
      noCommit = true;
    } else if (a === '--note' || a.startsWith('--note=')) {
      const v = a === '--note' ? argv[++i] : a.slice(7);
      const text = String(v === undefined ? '' : v).replace(/\s+/g, ' ').trim();
      if (!text) return { err: 'missing value for --note' };
      note = text;
    } else if (a.startsWith('-')) {
      return { err: 'unknown flag: ' + a };
    } else {
      pos.push(a);
    }
  }
  if (!pos.length) return { err: 'missing task id' };
  return { raw: pos.join(' '), note, noCommit };
}

function locate(text, ref, isBranch) {
  let key = ref;
  let hits = findLines(text, key);
  if (!hits.length && isBranch && /^t/.test(ref.sub || '') && /^[A-Z]/.test(ref.id)) {
    key = { id: ref.id, sub: null };
    hits = findLines(text, key);
  }
  return { key, hits };
}

function tick(text, hit, note) {
  const lines = text.split('\n');
  const cr = /\r$/.test(lines[hit.line]) ? '\r' : '';
  let line = lines[hit.line].replace(/\r$/, '').replace('[ ]', '[x]');
  if (note) line = line.replace(/\s+$/, '') + ' (' + note + ')';
  lines[hit.line] = line + cr;
  return lines.join('\n');
}

function commitPlan(targetRoot, config, planRel, message, noCommit) {
  if (noCommit) return '(commit skipped: --no-commit)';
  if (isGitIgnored(targetRoot, planRel)) return '(PLAN file is git-ignored; commit skipped)';
  const curBr = branch(targetRoot);
  const protectedBranches = config.git.protected || [];
  const allow = config.git.allowOnProtected || [];
  if (protectedBranches.includes(curBr) && !allow.some((g) => match(g, planRel.replace(/\\/g, '/')))) {
    return '(on protected branch ' + curBr + ' and not in git.allowOnProtected; commit skipped)';
  }
  git(targetRoot, ['add', '--', planRel]);
  const diff = spawnSync('git', ['-C', targetRoot, 'diff', '--cached', '--quiet', '--', planRel], { stdio: 'ignore' });
  if (diff.status === 0) return '(no changes to commit)';
  const c = spawnSync('git', ['-C', targetRoot, 'commit', '-m', message, '--', planRel], { encoding: 'utf8' });
  if (c.status !== 0) {
    const first = ((c.stderr || '').trim() || (c.stdout || '').trim()).split(/\r?\n/)[0];
    throw new Error(first || 'git commit failed');
  }
  return 'committed ' + message;
}

async function main(argv) {
  if (argv[0] !== 'tick') {
    console.error('rmt plan: ' + (argv[0] ? 'unknown subcommand: ' + argv[0] : 'missing subcommand'));
    console.error(USAGE);
    return 2;
  }
  const parsed = parseArgs(argv.slice(1));
  if (parsed.err) {
    console.error('rmt plan tick: ' + parsed.err);
    console.error(USAGE);
    return 2;
  }
  const ref = parseTaskRef(parsed.raw);
  if (!ref) {
    console.error('rmt plan tick: not a task id: ' + parsed.raw);
    console.error(USAGE);
    return 2;
  }
  const cwd = winPath(process.cwd());
  const loaded = loadConfig(cwd);
  if (!loaded.root) {
    console.error('rmt plan tick: not inside a git repository');
    return 3;
  }
  const { config } = loaded;
  const mainRoot = path.dirname(commonDir(cwd));
  const planRel = config.state.plan;
  const targetRoot = targetRootFor(cwd, config, parsed.noCommit, planRel);
  const planPath = path.join(targetRoot, planRel);
  if (!fs.existsSync(planPath)) {
    console.error('rmt plan tick: ' + planRel + ' not found in ' + targetRoot);
    return 1;
  }

  const who = String(coord.resolveWho(cwd, process.env) || 'plan-tick').replace(/[^A-Za-z0-9._-]/g, '-');
  let cDir = null;
  try {
    cDir = coord.coordDir(mainRoot);
  } catch (e) {}
  const coordEnv = { ...process.env, COORD_WHO: who };
  let locked = false;
  if (cDir && fs.existsSync(cDir)) {
    const rc = await coord.run(['wait', 'plan-md', 'plan-tick', '60'], { cwd: mainRoot, env: coordEnv, quiet: true });
    if (rc !== 0) {
      console.error('rmt plan tick: timed out waiting for plan-md lock');
      return 2;
    }
    locked = true;
  }

  try {
    const text = fs.readFileSync(planPath, 'utf8');
    const { key, hits } = locate(text, ref, parsed.raw.includes('/'));
    const open = hits.filter((h) => !h.ticked);
    if (open.length > 1) {
      const lines = text.split(/\r?\n/);
      console.error(open.length + ' open PLAN lines match ' + parsed.raw + ':');
      for (const h of open) console.error('  ' + (h.line + 1) + ': ' + lines[h.line].trim());
      console.error('pass the milestone, e.g. rmt plan tick M21.62-T30');
      return 1;
    }
    if (!open.length) {
      if (hits.length) {
        console.log('already ticked: ' + hits[0].text);
        return 0;
      }
      console.error('no open PLAN line for ' + parsed.raw);
      return 1;
    }
    if (open[0].open.length) {
      const lines = text.split(/\r?\n/);
      const n = open[0].open.length;
      console.error('PLAN OPEN: ' + canonTaskId(key) + ' has ' + n + ' open subtask' + (n === 1 ? '' : 's') + '; tick them first');
      for (const at of open[0].openAt) console.error('  ' + (at + 1) + ': ' + lines[at].trim());
      return 1;
    }
    fs.writeFileSync(planPath, tick(text, open[0], parsed.note));
    console.log('ticked ' + open[0].text);
    try {
      console.log(commitPlan(targetRoot, config, planRel, 'docs(plan): tick ' + canonTaskId(key), parsed.noCommit));
    } catch (e) {
      console.error('PLAN ticked but not committed: ' + String(e.message).split(/\r?\n/)[0]);
      return 1;
    }
    return 0;
  } finally {
    if (locked) await coord.run(['release', 'plan-md'], { cwd: mainRoot, env: coordEnv, quiet: true });
  }
}

module.exports = { main };
