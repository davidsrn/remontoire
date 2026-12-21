const { spawnSync } = require('child_process');

// Conflicting files if `theirs` were merged into `ours`, without touching any checkout. null: this git cannot tell (older than 2.38).
function conflicts(dir, ours, theirs) {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotepath=false', 'merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 });
  if (r.error || (r.status !== 0 && r.status !== 1)) return null;
  return r.status === 0 ? [] : [...new Set(r.stdout.trim().split('\n').slice(1).filter(Boolean))];
}

module.exports = { conflicts };
