const fs = require('fs');

function bashShell() {
  if (process.platform !== 'win32') return true;
  const candidates = [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || true;
}

module.exports = { bashShell };
