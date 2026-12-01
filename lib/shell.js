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

function killTree(child) {
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch (e) {
      /* already gone */
    }
  } else {
    try {
      spawnSync('pkill', ['-KILL', '-P', String(child.pid)], { stdio: 'ignore' });
    } catch (e) {}
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (e) {}
  }
  try {
    child.kill('SIGKILL');
  } catch (e) {
    /* already gone */
  }
}

module.exports = { bashShell, killTree };
