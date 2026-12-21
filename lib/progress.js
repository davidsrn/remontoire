const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ap = require('./autopilot');
const { loadConfig } = require('./config');
const { parseWorktrees } = require('./notify');
const shared = require('./shared');

const MAX_BYTES = 256 * 1024 * 1024;

function file(sid) {
  return ap.flagPath(sid) + '.progress';
}

function entries(dir, args) {
  return execFileSync('git', ['-C', dir, args[0], '-z', ...args.slice(1)], { encoding: 'utf8', maxBuffer: MAX_BYTES, stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\0')
    .filter(Boolean);
}

// STATUS.md and its archive do not count: every pause writes a handoff, so they always change.
function fingerprint(cwd) {
  const root = shared.mainRoot(cwd);
  const s = loadConfig(root).config.state;
  const skip = new Set([s.status, s.archive]);
  const h = crypto.createHash('sha256');
  const trees = parseWorktrees(root)
    .map((w) => w.path)
    .filter((d) => fs.existsSync(d));
  for (const dir of trees) {
    h.update('worktree ' + dir + '\0');
    for (const l of entries(dir, ['ls-tree', '-r', 'HEAD'])) if (!skip.has(l.slice(l.indexOf('\t') + 1))) h.update(l + '\0');
    for (const l of entries(dir, ['status', '--porcelain', '-uall'])) {
      const p = l.slice(3);
      if (skip.has(p)) continue;
      const st = fs.statSync(path.join(dir, p), { throwIfNoEntry: false });
      h.update(l + (st ? ' ' + st.size + ' ' + st.mtimeMs : '') + '\0');
    }
  }
  try {
    h.update(fs.readFileSync(path.join(root, s.plan)));
  } catch (e) {}
  return h.digest('hex');
}

// Returns how many wakes in a row found the repo exactly as the wake before left it.
function check(cwd, sid, busy) {
  let hash;
  try {
    hash = fingerprint(cwd);
  } catch (e) {
    return 0;
  }
  let prev = {};
  try {
    prev = JSON.parse(fs.readFileSync(file(sid), 'utf8'));
  } catch (e) {}
  const same = !busy && prev.hash === hash ? (prev.same || 0) + 1 : 0;
  try {
    fs.writeFileSync(file(sid), JSON.stringify({ hash, same }));
  } catch (e) {}
  return same;
}

function reset(sid) {
  try {
    fs.unlinkSync(file(sid));
  } catch (e) {}
}

module.exports = { fingerprint, check, reset };
