const fs = require('fs');
const os = require('os');
const path = require('path');

const PKG_ROOT = path.resolve(__dirname, '..');
const RUNTIME_ENTRIES = ['plugin.json', 'hooks.json', 'package.json', 'hooks', 'lib', 'bin', 'skills', 'assets'];

function pluginDir(home) {
  return path.join(home || os.homedir(), '.gemini', 'config', 'plugins', 'rmt');
}

function readVersion(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
    return typeof j.version === 'string' && j.version ? j.version : null;
  } catch {
    return null;
  }
}

function inspect(home) {
  const dest = pluginDir(home);
  let st;
  try {
    st = fs.lstatSync(dest);
  } catch (e) {
    if (e && e.code === 'ENOENT') return { state: 'absent', path: dest };
    throw e;
  }
  if (st.isSymbolicLink()) return { state: 'link', path: dest };
  if (!st.isDirectory()) return { state: 'not-dir', path: dest };
  const version = readVersion(dest);
  if (!version) return { state: 'invalid', path: dest };
  return { state: 'ok', path: dest, version };
}

function removeLink(p) {
  try {
    fs.unlinkSync(p);
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EISDIR') fs.rmdirSync(p);
    else throw e;
  }
}

function copyTree(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      copyTree(path.join(src, entry.name), path.join(dst, entry.name));
    }
    return;
  }
  fs.copyFileSync(src, dst);
  if (process.platform !== 'win32') fs.chmodSync(dst, st.mode & 0o777);
}

function sameRealPath(a, b) {
  try {
    const ra = fs.realpathSync(a);
    const rb = fs.realpathSync(b);
    return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  } catch {
    return false;
  }
}

function install({ srcRoot = PKG_ROOT, home } = {}) {
  const version = readVersion(srcRoot);
  if (!version) throw new Error('missing or invalid plugin.json in ' + srcRoot);
  for (const entry of RUNTIME_ENTRIES) {
    if (!fs.existsSync(path.join(srcRoot, entry))) throw new Error('missing runtime entry: ' + entry);
  }
  const dest = pluginDir(home);
  const parent = path.dirname(dest);
  let existing = null;
  try {
    existing = fs.lstatSync(dest);
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e;
  }
  const isLink = !!(existing && existing.isSymbolicLink());
  if (existing && !isLink && sameRealPath(srcRoot, dest)) {
    throw new Error('cannot install from the target directory itself');
  }
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.rmt-stage-'));
  try {
    for (const entry of RUNTIME_ENTRIES) {
      copyTree(path.join(srcRoot, entry), path.join(stage, entry));
    }
    if (!existing) {
      fs.renameSync(stage, dest);
    } else if (isLink) {
      removeLink(dest);
      fs.renameSync(stage, dest);
    } else {
      const backup = path.join(parent, '.rmt-old-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
      fs.renameSync(dest, backup);
      try {
        fs.renameSync(stage, dest);
      } catch (e) {
        try {
          fs.renameSync(backup, dest);
        } catch {}
        throw e;
      }
      fs.rmSync(backup, { recursive: true, force: true, maxRetries: 3 });
    }
  } finally {
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
  return { version, dest, replacedLink: isLink };
}

async function main(argv) {
  if (!argv || argv.length !== 1 || argv[0] !== 'install') {
    console.error('rmt agy: ' + (argv && argv.length ? 'unknown or invalid arguments' : 'missing subcommand'));
    console.error('Usage: rmt agy install');
    return 2;
  }
  try {
    const r = install();
    console.log('installed rmt ' + r.version + ' at ' + r.dest + (r.replacedLink ? ' (replaced link)' : ''));
    return 0;
  } catch (e) {
    console.error('rmt agy install: ' + e.message);
    return 1;
  }
}

module.exports = { PKG_ROOT, RUNTIME_ENTRIES, pluginDir, readVersion, inspect, install, main };
