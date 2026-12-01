const fs = require('fs');
const { spawnSync } = require('child_process');

function bashShell() {
  if (process.platform !== 'win32') return true;
  const candidates = [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || true;
}

function unixProcessPairs() {
  const r = spawnSync('ps', ['-e', '-o', 'pid=,ppid='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (!r.error && r.status === 0 && typeof r.stdout === 'string') {
    const pairs = [];
    for (const line of r.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      if (Number.isFinite(pid) && Number.isFinite(ppid) && pid > 0) pairs.push([pid, ppid]);
    }
    return pairs;
  }
  const pairs = [];
  if (!fs.existsSync('/proc')) return pairs;
  let entries;
  try {
    entries = fs.readdirSync('/proc');
  } catch (e) {
    return pairs;
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
      const idx = stat.lastIndexOf(')');
      if (idx === -1) continue;
      const ppid = Number(stat.slice(idx + 2).trim().split(/\s+/)[1]);
      const pid = Number(name);
      if (Number.isFinite(pid) && Number.isFinite(ppid) && pid > 0) pairs.push([pid, ppid]);
    } catch (e) {}
  }
  return pairs;
}

function unixDescendants(rootPid) {
  const root = Number(rootPid);
  if (!Number.isFinite(root) || root <= 0) return [];
  const childrenByParent = new Map();
  for (const [pid, ppid] of unixProcessPairs()) {
    let list = childrenByParent.get(ppid);
    if (!list) {
      list = [];
      childrenByParent.set(ppid, list);
    }
    list.push(pid);
  }
  const visited = new Set([root, process.pid]);
  const out = [];
  const queue = [root];
  while (queue.length) {
    const cur = queue.shift();
    for (const child of childrenByParent.get(cur) || []) {
      if (!visited.has(child)) {
        visited.add(child);
        out.push(child);
        queue.push(child);
      }
    }
  }
  return out;
}

function killTree(child) {
  if (!child) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch (e) {
      /* already gone */
    }
  } else if (child.pid) {
    const pids = unixDescendants(child.pid);
    try {
      process.kill(child.pid, 'SIGSTOP');
    } catch (e) {}
    for (const p of pids) {
      try {
        process.kill(p, 'SIGSTOP');
      } catch (e) {}
    }
    for (const p of unixDescendants(child.pid)) {
      if (!pids.includes(p)) pids.push(p);
    }
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (e) {}
    for (const p of pids) {
      try {
        process.kill(p, 'SIGKILL');
      } catch (e) {}
    }
  }
  try {
    child.kill('SIGKILL');
  } catch (e) {
    /* already gone */
  }
}

module.exports = { bashShell, killTree, unixDescendants };
