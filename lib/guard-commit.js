const fs = require('fs');
const path = require('path');
const { git, branch, topLevel } = require('./git');
const { loadConfig } = require('./config');
const { match } = require('./glob');

function nulLines(s) {
  return s.split('\0').filter(Boolean);
}

function sameTree(a, b) {
  try {
    return topLevel(a) === topLevel(b);
  } catch (e) {
    return false;
  }
}

// The agent hook runs before the command: files that a `git add` in the same command stages are not in the index yet.
function stagedBy({ dir, sub, args }) {
  try {
    return git(dir, ['-c', 'core.quotepath=false', sub, '--dry-run', ...args])
      .split('\n')
      .map((l) => /^(?:add|remove|rm) '(.*)'$/.exec(l))
      .filter(Boolean)
      .map((m) => m[1]);
  } catch (e) {
    return [];
  }
}

function checkCommit(dir, { all, release, adds = [] }) {
  const { config, found, configPath } = loadConfig(dir);
  if (!found) return { ok: true };
  const current = branch(dir);
  if (!config.git.protected.includes(current)) return { ok: true };
  const mh = git(dir, ['rev-parse', '--git-path', 'MERGE_HEAD']);
  if (fs.existsSync(path.resolve(dir, mh))) return { ok: true };
  const files = nulLines(git(dir, ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '-z']));
  for (const a of adds) if (sameTree(a.dir, dir)) files.push(...stagedBy(a));
  const unstaged = all ? nulLines(git(dir, ['-c', 'core.quotepath=false', 'diff', '--name-only', '-z'])) : [];
  if (unstaged.length) {
    return { ok: false, reason: 'Do not use git commit -a on ' + current + ': other sessions in this checkout may have edits in progress, and -a would commit them too (unstaged: ' + unstaged.join(', ') + '). Stage only your own files with git add <path> and commit without -a.' };
  }
  const bad = [...new Set(files)].filter((f) => {
    if (config.git.allowOnProtected.some((p) => match(p, f))) return false;
    if (release && config.git.releaseFiles.some((p) => match(p, f))) return false;
    return true;
  });
  if (!bad.length) return { ok: true };
  return { ok: false, reason: 'Task work is not committed on ' + current + ' (protected in ' + configPath + '). Disallowed files: ' + bad.join(', ') + '. Use a worktree under ' + config.git.worktreeDir + '/' + current + ' and land it with rmt land.' };
}

function main(argv) {
  try {
    const at = argv.indexOf('--msg-file');
    let release = false;
    if (at >= 0 && argv[at + 1]) {
      const first = fs.readFileSync(argv[at + 1], 'utf8').split(/\r?\n/)[0];
      release = first.includes('chore(release)');
    }
    const r = checkCommit(process.cwd(), { all: false, release });
    if (!r.ok) {
      process.stderr.write(r.reason + '\n');
      return 2;
    }
    return 0;
  } catch (e) {
    return 0;
  }
}

module.exports = { checkCommit, main };
