const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { tmpRoot, tmpRepo } = require('./helpers');

const ROOT = path.resolve(__dirname, '..');

// This machine may set API billing vars: hooks that read the budget get an explicit env.
const BLANK_HOME = tmpRoot();
const BLANK = {
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: '',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
  CLAUDE_CONFIG_DIR: '',
  HOME: BLANK_HOME,
  USERPROFILE: BLANK_HOME,
};

function hook(name, input, env = {}, timeoutMs) {
  return new Promise((resolve) => {
    const p = spawn('node', [path.join(ROOT, 'hooks', name + '.js')], { env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: '', ...env } });
    let out = '';
    let timer = null;
    if (timeoutMs) {
      timer = setTimeout(() => {
        p.kill();
        resolve({ out, code: 'timeout' });
      }, timeoutMs);
    }
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ out, code });
    });
    p.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}

function repoWithConfig(cfg = {}) {
  const repo = tmpRepo();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'remontoire.json'), JSON.stringify(cfg));
  return repo;
}

function use(five, seven, secs = 3) {
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  return JSON.stringify({
    five_hour: { utilization: five, resets_at: soon(secs) },
    seven_day: { utilization: seven, resets_at: soon(3) },
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { ROOT, BLANK_HOME, BLANK, hook, repoWithConfig, use, sleep };
