const fs = require('fs');
const path = require('path');
const { git } = require('./git');

const MARKER = '# rmt guard-commit';
const LINE = 'rmt guard-commit --msg-file "$1"; [ $? -ne 2 ] || exit 1';

function hookScript() {
  return '#!/bin/sh\n' + MARKER + '\ncommand -v rmt >/dev/null 2>&1 || exit 0\nrmt guard-commit --msg-file "$1"\n[ $? -ne 2 ] || exit 1\nexit 0\n';
}

function gitHookState(root) {
  const dir = path.resolve(root, git(root, ['rev-parse', '--git-path', 'hooks']));
  const file = path.join(dir, 'commit-msg');
  if (!fs.existsSync(file)) return { path: file, state: 'missing' };
  return { path: file, state: fs.readFileSync(file, 'utf8').includes(MARKER) ? 'ours' : 'foreign' };
}

function installGitHook(root) {
  const s = gitHookState(root);
  if (s.state === 'missing') {
    fs.mkdirSync(path.dirname(s.path), { recursive: true });
    fs.writeFileSync(s.path, hookScript(), { mode: 0o755 });
    fs.chmodSync(s.path, 0o755);
    return { path: s.path, state: 'installed', line: LINE };
  }
  return { path: s.path, state: s.state, line: LINE };
}

module.exports = { LINE, MARKER, hookScript, gitHookState, installGitHook };
