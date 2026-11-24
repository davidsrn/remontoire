const { execFileSync } = require('child_process');
const path = require('path');

function winPath(p) {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? m[1].toUpperCase() + ':' + (m[2] || '/') : p;
}

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function commonDir(dir) {
  return path.resolve(dir, git(dir, ['rev-parse', '--git-common-dir']));
}

function topLevel(dir) {
  return git(dir, ['rev-parse', '--show-toplevel']);
}

function branch(dir) {
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

module.exports = { winPath, git, commonDir, topLevel, branch };
