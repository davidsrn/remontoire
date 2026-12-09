const path = require('path');
const { winPath } = require('../lib/git');
const { checkCommit } = require('../lib/guard-commit');
const { loadConfig } = require('../lib/config');
const io = require('./_io');
const { readStdin, cwdOf, commandOf } = io;

const allow = () => {
  process.stdout.write(io.allow('PreToolUse'));
};

function deny(reason) {
  process.stdout.write(io.deny(reason, 'PreToolUse'));
}

const gitRe = (sub, flags) => new RegExp('(?:^|[;&|(\\n]\\s*)(?:\\S*[\\\\/])?git(?:\\.exe)?((?:\\s+(?:-C\\s+(?:"[^"]*"|\'[^\']*\'|\\S+)|-c\\s+\\S+|--no-pager|--no-optional-locks))*)\\s+' + sub + '\\b([^;&|\\n]*)', flags);

const BYPASS = 'Git hooks must not be bypassed. Do not skip or override them (--no-verify, -n, core.hooksPath); fix what the hook reports instead.';

function bypassed(cmd, cwd) {
  const dirOf = (hit) => {
    const c = /-C\s+("[^"]*"|'[^']*'|\S+)/.exec(hit[1] || '');
    return c ? path.resolve(cwd, winPath(c[1].replace(/^["']|["']$/g, ''))) : cwd;
  };
  const unquoted = cmd.replace(/"([^"]*)"|'([^']*)'/g, (m, a, b) => (/^core\.hooksPath/i.test(a || b || '') ? 'core.hooksPath' : ' '));
  if (/(?:-c\s+|\bconfig\b[^;&|\n]*\s|GIT_CONFIG_KEY_\d+=)core\.hooksPath/i.test(unquoted)) return loadConfig(cwd).found;
  for (const hit of cmd.matchAll(gitRe('commit', 'g'))) {
    const args = (hit[2] || '').replace(/"[^"]*"|'[^']*'/g, '');
    if (/(?:^|\s)--no-verify\b/.test(args) || /(?:^|\s)-[a-zA-Z]*n[a-zA-Z]*(?=\s|$)/.test(args)) return loadConfig(dirOf(hit)).found;
  }
  for (const hit of cmd.matchAll(gitRe('push', 'g'))) {
    if (/(?:^|\s)--no-verify\b/.test((hit[2] || '').replace(/"[^"]*"|'[^']*'/g, ''))) return loadConfig(dirOf(hit)).found;
  }
  return false;
}

readStdin((raw) => {
  try {
    if (io.disabled(raw, 'PreToolUse')) return;
    const input = JSON.parse(raw);
    const cmd = commandOf(input);
    if (bypassed(cmd, winPath(cwdOf(input)))) return deny(BYPASS);
    const hit = gitRe('commit').exec(cmd);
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
