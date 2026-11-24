const fs = require('fs');
const path = require('path');
const { topLevel } = require('./git');

const CONFIG_VERSION = 1;

const DEFAULTS = {
  version: CONFIG_VERSION,
  git: {
    mode: 'pr',
    base: 'main',
    protected: ['main'],
    allowOnProtected: [],
    merge: 'human',
    worktreeDir: 'worktrees',
    releaseFiles: [],
  },
  usage: { contextAt: [50, 80, 90], denyAgentAt: 90 },
  autopilot: { pause5h: 80, stop7d: 90, padSeconds: 120 },
  keepalive: { seconds: 3300 },
  state: { status: 'STATUS.md', questions: 'QUESTIONS.md', plan: 'PLAN.md' },
};

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function merge(base, over) {
  const out = {};
  for (const k of Object.keys(base)) {
    const d = base[k];
    const o = over[k];
    if (isObj(d)) out[k] = merge(d, isObj(o) ? o : {});
    else if (Array.isArray(d)) out[k] = Array.isArray(o) ? o : d;
    else out[k] = o !== undefined && typeof o === typeof d ? o : d;
  }
  return out;
}

function loadConfig(dir) {
  let root = null;
  try {
    root = topLevel(dir);
  } catch (e) {
    return { config: merge(DEFAULTS, {}), root: null, found: false, versionMismatch: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'remontoire.json'), 'utf8'));
    if (!isObj(parsed)) throw new Error('not an object');
    return { config: merge(DEFAULTS, parsed), root, found: true, versionMismatch: typeof parsed.version === 'number' && parsed.version > CONFIG_VERSION };
  } catch (e) {
    return { config: merge(DEFAULTS, {}), root, found: false, versionMismatch: false };
  }
}

module.exports = { CONFIG_VERSION, DEFAULTS, loadConfig };
