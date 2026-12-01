const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadConfig } = require('./config');
const { git, topLevel, commonDir, branch, winPath } = require('./git');
const { match } = require('./glob');
const coord = require('./coord');
const shared = require('./shared');

const USAGE = 'Usage: rmt handoff "<text>" [--who <name>] [--keep-coord] [--no-commit]';

function parseArgs(argv) {
  let whoOpt;
  let keepCoord = false;
  let noCommit = false;
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep-coord') {
      keepCoord = true;
    } else if (a === '--no-commit') {
      noCommit = true;
    } else if (a === '--who' || a.startsWith('--who=')) {
      const v = a === '--who' ? argv[++i] : a.slice(6);
      if (v === undefined || v === '') return { err: 'missing value for --who' };
      whoOpt = v;
    } else if (a.startsWith('-')) {
      return { err: 'unknown flag: ' + a };
    } else {
      pos.push(a);
    }
  }
  if (pos.length !== 1) return { err: pos.length ? 'unexpected argument: ' + pos[1] : 'missing handoff text' };
  const lines = String(pos[0]).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { err: 'handoff text is empty' };
  if (lines.length > 5) return { err: 'handoff exceeds 5 lines (got ' + lines.length + ')' };
  return { lines, whoOpt, keepCoord, noCommit };
}

function isGitIgnored(repoRoot, relPath) {
  const tracked = spawnSync('git', ['-C', repoRoot, 'ls-files', '--error-unmatch', '--', relPath], { stdio: 'ignore' });
  if (tracked.status === 0) return false;
  return spawnSync('git', ['-C', repoRoot, 'check-ignore', '-q', '--', relPath], { stdio: 'ignore' }).status === 0;
}

function escRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canWriteMainRoot(mainRoot, config, paths) {
  try {
    if (branch(mainRoot) !== config.git.base) return false;
    const mh = git(mainRoot, ['rev-parse', '--git-path', 'MERGE_HEAD']);
    if (fs.existsSync(path.resolve(mainRoot, mh))) return false;
  } catch (e) {
    return false;
  }
  const protectedBranches = config.git.protected || [];
  if (!protectedBranches.includes(config.git.base)) return true;
  const allow = config.git.allowOnProtected || [];
  return paths.every((p) => isGitIgnored(mainRoot, p) || allow.some((g) => match(g, p.replace(/\\/g, '/'))));
}

function normalizeLine(line, who, date) {
  const ownRe = new RegExp('^HANDOFF\\s+' + escRe(who) + '(?:\\s+\\d{4}-\\d{2}-\\d{2})?:\\s*(.*)$');
  const m = ownRe.exec(line);
  if (m) return 'HANDOFF ' + who + ' ' + date + ': ' + m[1].trim();
  const bare = /^HANDOFF\s+(.*)$/.exec(line);
  return 'HANDOFF ' + who + ' ' + date + ': ' + (bare ? bare[1].trim() : line);
}

async function main(argv) {
  const cwd = winPath(process.cwd());
  const loaded = loadConfig(cwd);
  if (!loaded.root) {
    console.error('rmt handoff: not inside a git repository');
    return 3;
  }
  const parsed = parseArgs(argv);
  if (parsed.err) {
    console.error('rmt handoff: ' + parsed.err);
    console.error(USAGE);
    return 2;
  }

  const { config } = loaded;
  const mainRoot = path.dirname(commonDir(cwd));
  const checkoutRoot = topLevel(cwd);
  const rawWho = parsed.whoOpt || coord.resolveWho(cwd, process.env);
  if (
    !parsed.whoOpt &&
    !process.env.COORD_WHO &&
    !coord.readPin(cwd, process.env) &&
    (!rawWho || ['main', 'master', 'HEAD'].includes(rawWho) || config.git.protected.includes(rawWho))
  ) {
    console.error('rmt handoff: on ' + (rawWho || 'detached HEAD') + ' without a session name; pass --who <name>, set COORD_WHO, or run rmt coord hello first');
    return 2;
  }
  const who = String(rawWho).replace(/[^A-Za-z0-9._-]/g, '-');

  const statusRel = config.state.status;
  const archiveRel = config.state.archive;
  let targetRoot = checkoutRoot;
  if (checkoutRoot === mainRoot) {
    targetRoot = mainRoot;
  } else if (
    isGitIgnored(mainRoot, statusRel) &&
    (fs.existsSync(path.join(mainRoot, statusRel)) || !fs.existsSync(path.join(checkoutRoot, statusRel)))
  ) {
    targetRoot = mainRoot;
  } else if (!parsed.noCommit && canWriteMainRoot(mainRoot, config, [statusRel])) {
    targetRoot = mainRoot;
  }

  let cDir = null;
  try {
    cDir = coord.coordDir(mainRoot);
  } catch (e) {}
  const coordEnv = { ...process.env, COORD_WHO: who };
  let locked = false;
  if (cDir && fs.existsSync(cDir)) {
    const rc = await coord.run(['wait', 'status-md', 'handoff', '60'], { cwd: mainRoot, env: coordEnv, quiet: true });
    if (rc !== 0) {
      console.error('rmt handoff: timed out waiting for status-md lock');
      return 2;
    }
    locked = true;
  }

  let commitNote = '';
  try {
    const date = new Date().toISOString().slice(0, 10);
    const formatted = parsed.lines.map((l) => normalizeLine(l, who, date));
    const statusPath = path.join(targetRoot, statusRel);
    let line1 = 'IN_PROGRESS';
    let existingBody = [];
    if (fs.existsSync(statusPath)) {
      const rawLines = fs.readFileSync(statusPath, 'utf8').split(/\r?\n/);
      if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
      if (rawLines.length && rawLines[0].trim()) line1 = rawLines[0];
      existingBody = rawLines.slice(1);
    }

    const sameWhoRe = new RegExp('^HANDOFF\\s+' + escRe(who) + '(?:\\s+\\d{4}-\\d{2}-\\d{2})?:');
    const oldSameWho = [];
    const kept = [];
    for (const l of existingBody) {
      if (sameWhoRe.test(l)) oldSameWho.push(l);
      else if (/^\s*\(none yet\)\s*$/i.test(l)) continue;
      else kept.push(l);
    }

    const isStructural = (l) => l.trim() === '' || /^\s*#+(\s|$)/.test(l);
    const otherHandoffIdx = [];
    const entryIdx = [];
    for (let i = 0; i < kept.length; i++) {
      if (isStructural(kept[i])) continue;
      if (kept[i].startsWith('HANDOFF')) otherHandoffIdx.push(i);
      else entryIdx.push(i);
    }

    const total = formatted.length + otherHandoffIdx.length + entryIdx.length;
    const evicted = [];
    const dropIdx = new Set();
    if (total > 30) {
      let need = total - 30;
      for (let i = 0; i < entryIdx.length && need > 0; i++) {
        evicted.push(kept[entryIdx[i]]);
        dropIdx.add(entryIdx[i]);
        need--;
      }
      for (let i = otherHandoffIdx.length - 1; i >= 0 && need > 0; i--) {
        evicted.push(kept[otherHandoffIdx[i]]);
        dropIdx.add(otherHandoffIdx[i]);
        need--;
      }
    }
    const toArchive = [...oldSameWho, ...evicted];
    const handoffBlock = [...formatted, ...otherHandoffIdx.filter((i) => !dropIdx.has(i)).map((i) => kept[i])];
    const handoffSet = new Set(otherHandoffIdx);
    const hHeadingIdx = kept.findIndex((l) => /^\s*#+\s+handoffs?\b/i.test(l));
    const bodyOut = [];
    if (hHeadingIdx >= 0) {
      for (let i = 0; i <= hHeadingIdx; i++) {
        if (!handoffSet.has(i) && !dropIdx.has(i)) bodyOut.push(kept[i]);
      }
      bodyOut.push(...handoffBlock);
      for (let i = hHeadingIdx + 1; i < kept.length; i++) {
        if (!handoffSet.has(i) && !dropIdx.has(i)) bodyOut.push(kept[i]);
      }
    } else {
      bodyOut.push(...handoffBlock);
      for (let i = 0; i < kept.length; i++) {
        if (!handoffSet.has(i) && !dropIdx.has(i)) bodyOut.push(kept[i]);
      }
    }

    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    fs.writeFileSync(statusPath, [line1, ...bodyOut].join('\n') + '\n');

    let archiveUpdated = false;
    if (toArchive.length > 0) {
      const archivePath = path.join(targetRoot, archiveRel);
      fs.mkdirSync(path.dirname(archivePath), { recursive: true });
      if (!fs.existsSync(archivePath)) {
        fs.writeFileSync(archivePath, '# Status archive\n\n' + toArchive.join('\n') + '\n');
      } else {
        const curArch = fs.readFileSync(archivePath, 'utf8');
        const sep = curArch === '' || curArch.endsWith('\n') ? '' : '\n';
        fs.writeFileSync(archivePath, curArch + sep + toArchive.join('\n') + '\n');
      }
      archiveUpdated = true;
    }

    if (parsed.noCommit) {
      commitNote = '(commit skipped: --no-commit)';
    } else if (isGitIgnored(targetRoot, statusRel)) {
      commitNote = '(status file is git-ignored; commit skipped)';
    } else {
      const curBr = branch(targetRoot);
      const paths = [statusRel];
      if (archiveUpdated && !isGitIgnored(targetRoot, archiveRel)) paths.push(archiveRel);
      const protectedBranches = config.git.protected || [];
      const allow = config.git.allowOnProtected || [];
      const allowedAll = paths.every((p) => allow.some((g) => match(g, p.replace(/\\/g, '/'))));
      if (protectedBranches.includes(curBr) && !allowedAll) {
        commitNote = '(on protected branch ' + curBr + ' and not in git.allowOnProtected; commit skipped)';
      } else {
        git(targetRoot, ['add', '--', ...paths]);
        const diff = spawnSync('git', ['-C', targetRoot, 'diff', '--cached', '--quiet', '--', ...paths], { stdio: 'ignore' });
        if (diff.status === 0) {
          commitNote = '(no changes to commit)';
        } else {
          git(targetRoot, ['commit', '-m', 'docs(status): handoff ' + who, '--', ...paths]);
          commitNote = 'committed docs(status): handoff ' + who;
        }
      }
    }
  } finally {
    if (locked) await coord.run(['release', 'status-md'], { cwd: mainRoot, env: coordEnv, quiet: true });
  }

  if (!parsed.keepCoord && cDir) {
    const localSession = fs.existsSync(path.join(cDir, 'sessions', who));
    const sharedSession =
      shared.multiRepoOn(mainRoot) &&
      shared.entries().some((e) => e.who === who && e.key === shared.repoInfo(mainRoot).key);
    if (localSession || sharedSession) {
      await coord.run(['bye'], { cwd: mainRoot, env: coordEnv, quiet: true });
    }
  }

  console.log('handoff written for ' + who + ' (' + parsed.lines.length + ' line(s)) - ' + commitNote);
  return 0;
}

module.exports = { main };
