const fs = require('fs');
const path = require('path');
const { winPath, git, branch } = require('../lib/git');
const { loadConfig } = require('../lib/config');
const { match } = require('../lib/glob');

function lines(s) {
  return s.split(/\r?\n/).filter(Boolean);
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw);
    const cmd = (input.tool_input && input.tool_input.command) || '';
    const re = /(?:^|[;&|(\n]\s*)(?:\S*[\\/])?git(?:\.exe)?((?:\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|-c\s+\S+|--no-pager|--no-optional-locks))*)\s+commit\b([^;&|\n]*)/;
    const hit = re.exec(cmd);
    if (!hit) return;
    let dir = winPath(input.cwd || process.cwd());
    const c = /-C\s+("[^"]*"|'[^']*'|\S+)/.exec(hit[1] || '');
    if (c) dir = path.resolve(dir, winPath(c[1].replace(/^["']|["']$/g, '')));
    const { config, found } = loadConfig(dir);
    if (!found) return;
    const current = branch(dir);
    if (!config.git.protected.includes(current)) return;
    const mh = git(dir, ['rev-parse', '--git-path', 'MERGE_HEAD']);
    if (fs.existsSync(path.resolve(dir, mh))) return;
    const args = (hit[2] || '').replace(/"[^"]*"|'[^']*'/g, '');
    const all = /(?:^|\s)--all\b/.test(args) || /(?:^|\s)-[a-zA-Z]*a[a-zA-Z]*(?=\s|$)/.test(args);
    let files = lines(git(dir, ['diff', '--cached', '--name-only']));
    if (all) files = files.concat(lines(git(dir, ['diff', '--name-only'])));
    const release = cmd.includes('chore(release)');
    const bad = [...new Set(files)].filter((f) => {
      if (config.git.allowOnProtected.some((p) => match(p, f))) return false;
      if (release && config.git.releaseFiles.some((p) => match(p, f))) return false;
      return true;
    });
    if (!bad.length) return;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Task work is not committed on ' + current + ' (protected in .claude/remontoire.json). Disallowed files: ' + bad.join(', ') + '. Use a worktree under ' + config.git.worktreeDir + '/' + current + ' and land it with rmt land.',
      },
    }));
  } catch (e) {}
});
