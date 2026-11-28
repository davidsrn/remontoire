const path = require('path');
const { winPath } = require('../lib/git');
const { checkCommit } = require('../lib/guard-commit');
const io = require('./_io');
const { readStdin, cwdOf, commandOf } = io;

const allow = () => {
  process.stdout.write(io.allow('PreToolUse'));
};

function deny(reason) {
  process.stdout.write(io.deny(reason, 'PreToolUse'));
}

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
    const args = (hit[2] || '').replace(/"[^"]*"|'[^']*'/g, '');
    const all = /(?:^|\s)--all\b/.test(args) || /(?:^|\s)-[a-zA-Z]*a[a-zA-Z]*(?=\s|$)/.test(args);
    const r = checkCommit(dir, { all, release: cmd.includes('chore(release)') });
    if (r.ok) return allow();
    deny(r.reason);
  } catch (e) {
    allow();
  }
});
