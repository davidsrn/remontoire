const { execFileSync } = require('child_process');
const path = require('path');

function winPath(p) {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? m[1].toUpperCase() + ':' + (m[2] || '/') : p;
}

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

// Hooks ask for the same two paths many times per run. Failures are not kept: the directory may become a repo later.
function memo(fn) {
  const seen = new Map();
  return (dir) => {
    const key = path.resolve(dir);
    if (!seen.has(key)) seen.set(key, fn(dir));
    return seen.get(key);
  };
}

const commonDir = memo((dir) => path.resolve(dir, git(dir, ['rev-parse', '--git-common-dir'])));

const topLevel = memo((dir) => git(dir, ['rev-parse', '--show-toplevel']));

function branch(dir) {
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

module.exports = { winPath, git, commonDir, topLevel, branch };
