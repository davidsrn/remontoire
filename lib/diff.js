const { spawnSync } = require('child_process');

const MAX_BYTES = 256 * 1024 * 1024;
const PATCH = ['-p', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];

function unquote(p) {
  return p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p.replace(/\t$/, '');
}

function runPatch(dir, args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: MAX_BYTES, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.error || r.status !== 0) throw r.error || new Error('git ' + args[0] + ' failed');
  return parse(r.stdout);
}

// Hunk sizes decide what is content, so an added line that looks like a file header is still content.
function parse(out) {
  const lines = [];
  let commit = null;
  let from = null;
  let file = null;
  let dels = 0;
  let adds = 0;
  let at = 0;
  for (const l of out.split('\n')) {
    if (dels > 0 && l[0] === '-') {
      dels--;
      lines.push({ commit, file: from || file, line: 0, added: false, text: l.slice(1) });
    } else if (adds > 0 && l[0] === '+') {
      adds--;
      lines.push({ commit, file, line: at++, added: true, text: l.slice(1) });
    } else if (l[0] === '\0') commit = l.slice(1);
    else if (l.startsWith('--- ')) from = l === '--- /dev/null' ? null : unquote(l.slice(4)).slice(2);
    else if (l.startsWith('+++ ')) file = l === '+++ /dev/null' ? null : unquote(l.slice(4)).slice(2);
    else {
      const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
      if (m) {
        dels = m[1] === undefined ? 1 : Number(m[1]);
        at = Number(m[2]);
        adds = m[3] === undefined ? 1 : Number(m[3]);
      }
    }
  }
  return lines;
}

function stagedLines(dir) {
  return runPatch(dir, ['diff', '--cached', ...PATCH]);
}

function commitLines(dir, head, bases) {
  return runPatch(dir, ['log', '--format=%x00%h', ...PATCH, head, '--not', ...bases, '--']);
}

function branchLines(dir, base, head) {
  return runPatch(dir, ['diff', ...PATCH, base + '...' + head, '--']);
}

module.exports = { parse, stagedLines, commitLines, branchLines };
