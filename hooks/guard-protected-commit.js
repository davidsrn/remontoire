const fs = require('fs');
const path = require('path');
const { winPath, git, branch } = require('../lib/git');
const { loadConfig } = require('../lib/config');
const { match } = require('../lib/glob');
const { isAgy, readStdin, cwdOf, commandOf } = require('./_io');

function nulLines(s) {
  return s.split('\0').filter(Boolean);
}

const allow = () => {
  if (isAgy) process.stdout.write('{"decision":"allow"}');
};

readStdin((raw) => {
  try {
    const input = JSON.parse(raw);
    const cmd = commandOf(input);
    const re = /(?:^|[;&|(\n]\s*)(?:\S*[\\/])?git(?:\.exe)?((?:\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|-c\s+\S+|--no-pager|--no-optional-locks))*)\s+commit\b([^;&|\n]*)/;
    const hit = re.exec(cmd);
    if (!hit) return allow();
    let dir = winPath(cwdOf(input));
    const c = /-C\s+("[^"]*"|'[^']*'|\S+)/.exec(hit[1] || '');
    if (c) dir = path.resolve(dir, winPath(c[1].replace(/^["']|["']$/g, '')));
    const { config, found, configPath } = loadConfig(dir);
    if (!found) return allow();
    const current = branch(dir);
    if (!config.git.protected.includes(current)) return allow();
    const mh = git(dir, ['rev-parse', '--git-path', 'MERGE_HEAD']);
    if (fs.existsSync(path.resolve(dir, mh))) return allow();
    const args = (hit[2] || '').replace(/"[^"]*"|'[^']*'/g, '');
    const all = /(?:^|\s)--all\b/.test(args) || /(?:^|\s)-[a-zA-Z]*a[a-zA-Z]*(?=\s|$)/.test(args);
    let files = nulLines(git(dir, ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '-z']));
    if (all) files = files.concat(nulLines(git(dir, ['-c', 'core.quotepath=false', 'diff', '--name-only', '-z'])));
    const release = cmd.includes('chore(release)');
    const bad = [...new Set(files)].filter((f) => {
      if (config.git.allowOnProtected.some((p) => match(p, f))) return false;
      if (release && config.git.releaseFiles.some((p) => match(p, f))) return false;
      return true;
    });
    if (!bad.length) return allow();
    const reason = 'Task work is not committed on ' + current + ' (protected in ' + configPath + '). Disallowed files: ' + bad.join(', ') + '. Use a worktree under ' + config.git.worktreeDir + '/' + current + ' and land it with rmt land.';
    if (isAgy) {
      process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
    } else {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      }));
    }
  } catch (e) {
    allow();
  }
});
