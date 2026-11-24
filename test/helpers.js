const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function tmpRoot() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rmt-'));
  const dir = path.join(base, 'rmt tést á');
  fs.mkdirSync(dir);
  return dir;
}

function tmpRepo(opts = {}) {
  const dir = path.join(tmpRoot(), opts.name || 'repo');
  fs.mkdirSync(dir);
  const g = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  g('init', '-b', opts.branch || 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), 'test\n');
  g('add', '-A');
  g('commit', '-m', 'init');
  return dir;
}

function runHook(name, input, env = {}) {
  const r = spawnSync('node', [path.join(ROOT, 'hooks', name + '.js')], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { stdout: r.stdout, code: r.status };
}

function runRmt(args, { cwd, env } = {}) {
  const r = spawnSync('node', [path.join(ROOT, 'bin', 'rmt'), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { stdout: r.stdout, stderr: r.stderr, code: r.status };
}

module.exports = { tmpRoot, tmpRepo, runHook, runRmt };
