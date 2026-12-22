const fs = require('fs');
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

const BYPASS = 'Git hooks must not be bypassed. Do not skip or override them (--no-verify, -n, core.hooksPath); fix what the hook reports instead.';

const PYTHON_STDIN = 'Do not run python on stdin (python -); write the script to a file and run that.';

function tokenize(cmd, ps) {
  const statements = [];
  let stmt = [];
  let tok = null;
  const push = () => {
    if (tok) stmt.push(tok);
    tok = null;
  };
  const end = (c) => {
    push();
    const last = statements[statements.length - 1];
    if (stmt.length) {
      stmt.opens = c === '(' ? 1 : 0;
      stmt.closes = c === ')' ? 1 : 0;
      statements.push(stmt);
    } else if (last && c === '(') last.opens++;
    else if (last && c === ')') last.closes++;
    stmt = [];
  };
  const add = (c, quoted) => {
    if (!tok) tok = { t: '', q: quoted };
    tok.t += c;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if ((ps ? c === '`' : c === '\\' || c === '`') && /^\r?\n/.test(cmd.slice(i + 1, i + 3))) {
      i += cmd[i + 1] === '\r' ? 2 : 1;
    } else if (ps ? c === '`' && i + 1 < cmd.length : c === '\\' && /["';&| ]/.test(cmd[i + 1] || '')) {
      add(cmd[++i], false);
    } else if (c === '"') {
      add('', true);
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        if (ps) {
          if (cmd[i] === '`' && i + 1 < cmd.length) i++;
        } else if (cmd[i] === '\\' && /["\\$`]/.test(cmd[i + 1] || '')) i++;
        else if (cmd[i] === '\\' && /^\r?\n/.test(cmd.slice(i + 1, i + 3))) {
          i += cmd[i + 1] === '\r' ? 2 : 1;
          continue;
        }
        tok.t += cmd[i];
      }
    } else if (c === "'") {
      add('', true);
      for (i++; i < cmd.length && (cmd[i] !== "'" || (ps && cmd[i + 1] === "'")); i++) {
        if (ps && cmd[i] === "'") i++;
        tok.t += cmd[i];
      }
    } else if (/[;&|()\n]/.test(c)) end(c);
    else if (/\s/.test(c)) push();
    else add(c, false);
  }
  end();
  return statements;
}

const GLOBAL_VALUE = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source'];
const SHORT_VALUE = 'mFCctuS';
const SHORT_NEXT = 'mFCct';
const LONG_NEXT = ['--message', '--file', '--author', '--date', '--template', '--trailer', '--cleanup', '--reuse-message', '--reedit-message', '--fixup', '--squash'];
const CONFIG_NEXT = ['-f', '--file', '--blob', '--default', '--type', '--comment'];
const CONFIG_READ = ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--unset', '--unset-all', '--list', '-l'];
const WRAPPERS = new Map([
  ['env', ['-u', '-C']],
  ['command', []],
  ['time', []],
  ['timeout', ['-s', '-k', '--signal', '--kill-after']],
  ['exec', ['-a']],
  ['nice', ['-n', '--adjustment']],
  ['nohup', []],
  ['xargs', ['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--max-lines', '--max-chars', '--delimiter', '--arg-file']],
  ['sudo', ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T', '--user', '--group', '--chdir', '--host', '--prompt', '--role', '--type', '--other-user', '--command-timeout', '--close-from']],
]);
const NO_VERIFY = /^--no-veri(?:fy?)?$/;
const HOOKS_PATH = /^core\.hookspath(?:=|$)/i;

function commandIndex(texts) {
  let i = 0;
  for (;;) {
    const t = texts[i];
    if (t === undefined) return null;
    if (/^[A-Za-z_]\w*=/.test(t)) i++;
    else if (WRAPPERS.has(t)) {
      const takes = WRAPPERS.get(t);
      i++;
      while (texts[i] !== undefined && (texts[i].startsWith('-') || /^[A-Za-z_]\w*=/.test(texts[i]))) {
        if (texts[i] === '--') {
          i++;
          break;
        }
        i += takes.includes(texts[i]) ? 2 : 1;
      }
      if (t === 'timeout') i++;
    } else break;
  }
  return i;
}

function gitOf(stmt, cwd) {
  const texts = stmt.map((x) => x.t);
  let i = commandIndex(texts);
  if (!/^(?:.*[\\/])?git(?:\.exe)?$/i.test(texts[i])) return null;
  const g = { dir: cwd, hooks: false };
  for (i++; i < texts.length && texts[i].startsWith('-'); i++) {
    const [name, ...rest] = texts[i].split('=');
    const value = () => (rest.length ? rest.join('=') : texts[++i] || '');
    if (!GLOBAL_VALUE.includes(name)) continue;
    const v = value();
    if (name === '-C') g.dir = path.resolve(g.dir, winPath(v));
    else if ((name === '-c' || name === '--config-env') && HOOKS_PATH.test(v)) g.hooks = true;
  }
  g.sub = texts[i];
  g.args = texts.slice(i + 1);
  return g;
}

function commitFlags(args) {
  const f = { all: false, noVerify: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a === '--all') f.all = true;
    else if (NO_VERIFY.test(a)) f.noVerify = true;
    else if (LONG_NEXT.includes(a)) i++;
    else if (/^-[^-]/.test(a)) {
      for (let k = 1; k < a.length; k++) {
        const c = a[k];
        if (c === 'n') f.noVerify = true;
        else if (c === 'a') f.all = true;
        if (SHORT_VALUE.includes(c)) {
          if (k === a.length - 1 && SHORT_NEXT.includes(c)) i++;
          break;
        }
      }
    }
  }
  return f;
}

function configSets(args) {
  if (args.some((a) => CONFIG_READ.includes(a))) return false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    if (CONFIG_NEXT.includes(args[i])) i++;
    else if (!args[i].startsWith('-')) pos.push(args[i]);
  }
  if (pos[0] === 'get' || pos[0] === 'list' || pos[0] === 'unset') return false;
  if (pos[0] === 'set') pos.shift();
  return pos.length >= 2 && /^core\.hookspath$/i.test(pos[0]);
}

function envOverride(stmt) {
  for (let i = 0; i < stmt.length; i++) {
    if (stmt[i].q) continue;
    for (let n = 1; n <= 3; n++) {
      const joined = stmt.slice(i, i + n).map((x) => x.t).join('');
      if (/^(?:\$env:)?GIT_CONFIG_KEY_\d+=core\.hookspath$/i.test(joined)) return true;
      if (n === 3 && /^(?:\$env:)?GIT_CONFIG_PARAMETERS=.*core\.hookspath/i.test(joined)) return true;
    }
  }
  return false;
}

const PYTHON = /^(?:.*[\\/])?python3?(?:\.exe)?$/i;

function ansiC(t) {
  return t
    .replace(/\\x([0-9a-f]{1,2})|\\u([0-9a-f]{1,4})|\\([0-7]{1,3})/gi, (m, x, u, o) => String.fromCharCode(parseInt(x || u || o, x || u ? 16 : 8)))
    .replace(/\$/g, '');
}

function pythonLike(t, ps, loose) {
  return PYTHON.test(t) || (loose && !ps && /^(?:\$|`)/.test(t)) || PYTHON.test(ansiC(t));
}

function heredocFree(cmd, ps) {
  if (ps) return cmd;
  const out = [];
  const pending = [];
  let q = '';
  let arith = 0;
  let test = 0;
  for (const line of cmd.split('\n')) {
    if (pending.length) {
      const text = line.replace(/\r$/, '');
      if ((pending[0].dash ? text.replace(/^\t+/, '') : text) === pending[0].word) pending.shift();
      continue;
    }
    out.push(line);
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q === "'") {
        if (c === "'") q = '';
      } else if (c === '\\') i++;
      else if (q === '"') {
        if (c === '"') q = '';
      } else if (c === '"' || c === "'") q = c;
      else if (c === '#' && (i === 0 || /[\s;&|(]/.test(line[i - 1]))) break;
      else if (c === '(' && line[i + 1] === '(') {
        arith++;
        i++;
      } else if (c === ')' && line[i + 1] === ')' && arith > 0) {
        arith--;
        i++;
      } else if (c === '[' && line[i + 1] === '[') {
        test++;
        i++;
      } else if (c === ']' && line[i + 1] === ']' && test > 0) {
        test--;
        i++;
      } else if (!arith && !test && c === '<' && line[i + 1] === '<' && line[i + 2] !== '<' && line[i - 1] !== '<') {
        const m = /^<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/.exec(line.slice(i));
        if (m) {
          pending.push({ word: m[3], dash: m[1] === '-' });
          i += m[0].length - 1;
        } else i++;
      }
    }
  }
  return out.join('\n');
}

function stdinArgs(stmt, k) {
  while (k < stmt.length && stmt[k].t.startsWith('-') && (stmt[k].t !== '-' || stmt[k].q)) {
    if (!stmt[k].q && (stmt[k].t === '-c' || stmt[k].t === '-m')) return false;
    k++;
  }
  return k < stmt.length && stmt[k].t === '-' && !stmt[k].q;
}

function pythonStdin(statements, ps, loose) {
  return statements.some((stmt, n) => {
    const texts = stmt.map((x) => x.t);
    const i = commandIndex(texts);
    if (texts[i] === undefined || !pythonLike(texts[i], ps, loose)) return false;
    if (texts[i] === '$' && !stmt[i].q && i === stmt.length - 1) {
      let depth = stmt.opens;
      for (let j = n + 1; j < statements.length && depth > 0; j++) {
        depth += statements[j].opens - statements[j].closes;
        if (depth <= 0) return j + 1 < statements.length && stdinArgs(statements[j + 1], 0);
      }
      return false;
    }
    let k = i + 1;
    if (texts[i].startsWith('`') && !stmt[i].q) {
      let j = i;
      while (j < stmt.length && !(texts[j].endsWith('`') && (j > i || texts[j].length > 1))) j++;
      k = j + 1;
    }
    return stdinArgs(stmt, k);
  });
}

const POSIX_SHELL = /^(?:.*[\\/])?(?:ba|z|da|k)?sh(?:\.exe)?$/i;
const PWSH = /^(?:.*[\\/])?(?:pwsh|powershell)(?:\.exe)?$/i;
const SHELL_VALUE = ['-o', '+o', '-O', '+O', '--rcfile', '--init-file'];
const MAX_NESTING = 4;

function innerCommand(stmt, ps) {
  const texts = stmt.map((x) => x.t);
  const i = commandIndex(texts);
  if (texts[i] === undefined) return null;
  if (texts[i] === 'eval') return { cmd: texts.slice(i + 1).join(' '), ps, sameShell: true };
  if (PWSH.test(texts[i])) {
    const k = texts.findIndex((t, n) => n > i && /^-c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/i.test(t));
    return k < 0 ? null : { cmd: texts.slice(k + 1).join(' '), ps: true };
  }
  if (!POSIX_SHELL.test(texts[i])) return null;
  let run = false;
  let k = i + 1;
  for (; k < texts.length && /^[-+]./.test(texts[k]); k++) {
    if (texts[k] === '--') {
      k++;
      break;
    }
    if (/^-[a-z]*c[a-z]*$/.test(texts[k])) run = true;
    if (SHELL_VALUE.includes(texts[k]) || /^-[a-z]+o$/.test(texts[k])) k++;
  }
  return run && k < texts.length ? { cmd: texts[k], ps: false } : null;
}

function cdTarget(stmt, dir) {
  const texts = stmt.map((x) => x.t);
  const i = commandIndex(texts);
  if (!/^(?:cd|pushd|chdir|set-location|sl)$/i.test(texts[i] || '')) return null;
  const to = texts.slice(i + 1).filter((t) => !/^-(?:-|[LP]|path|literalpath)$/i.test(t))[0];
  if (!to || /^[-~]|[$`*?]/.test(to)) return null;
  const abs = path.resolve(dir, winPath(to));
  return fs.existsSync(abs) ? abs : null;
}

// Every statement with the directory it runs in, including those inside bash -c, eval and pwsh -Command.
function flatten(statements, cwd, ps, depth = 0) {
  const out = [];
  const outer = [];
  let dir = cwd;
  for (const stmt of statements) {
    out.push({ stmt, dir });
    const inner = depth < MAX_NESTING ? innerCommand(stmt, ps) : null;
    if (inner) {
      const sub = flatten(tokenize(inner.cmd, inner.ps), dir, inner.ps, depth + 1);
      out.push(...sub);
      if (inner.sameShell && sub.length) dir = sub.end;
    }
    dir = cdTarget(stmt, dir) || dir;
    for (let n = 0; n < stmt.opens; n++) outer.push(dir);
    for (let n = 0; n < stmt.closes; n++) dir = outer.length ? outer.pop() : cwd;
  }
  out.end = dir;
  return out;
}

function bypassed(flat) {
  for (const { stmt, dir: cwd } of flat) {
    let dir = cwd;
    let hit = envOverride(stmt);
    const g = gitOf(stmt, cwd);
    if (g) {
      dir = g.dir;
      hit = hit || g.hooks;
      if (g.sub === 'config') hit = hit || configSets(g.args);
      else if (g.sub === 'commit') hit = hit || commitFlags(g.args).noVerify;
      else if (g.sub === 'push') hit = hit || g.args.some((a) => NO_VERIFY.test(a));
    }
    if (hit && loadConfig(dir).found) return true;
  }
  return false;
}

readStdin((raw) => {
  try {
    if (io.disabled(raw, 'PreToolUse')) return;
    const input = JSON.parse(raw);
    const cmd = commandOf(input);
    const cwd = winPath(cwdOf(input));
    const ps = input.tool_name === 'PowerShell' || (io.isAgy && process.platform === 'win32');
    const statements = tokenize(cmd, ps);
    const flat = flatten(statements, cwd, ps);
    if (bypassed(flat)) return deny(BYPASS);
    if (pythonStdin(statements, ps, false) || pythonStdin(tokenize(heredocFree(cmd, ps), ps), ps, true)) return deny(PYTHON_STDIN);
    const adds = [];
    for (const { stmt, dir } of flat) {
      const g = gitOf(stmt, dir);
      if (g && (g.sub === 'add' || g.sub === 'stage' || g.sub === 'rm')) adds.push({ dir: g.dir, sub: g.sub === 'rm' ? 'rm' : 'add', args: g.args });
      if (!g || g.sub !== 'commit') continue;
      const r = checkCommit(g.dir, { all: commitFlags(g.args).all, release: cmd.includes('chore(release)'), adds });
      if (!r.ok) return deny(r.reason);
    }
    allow();
  } catch (e) {
    allow();
  }
});
