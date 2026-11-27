const fs = require('fs');
const path = require('path');
const { topLevel } = require('./git');

const CONFIG_VERSION = 1;
const VALID_HOSTS = ['claude', 'antigravity', 'both'];
const EFFORT_TIERS = ['low', 'medium', 'high'];

const DEFAULTS = {
  version: CONFIG_VERSION,
  host: 'both',
  git: {
    mode: 'pr',
    base: 'main',
    protected: ['main'],
    allowOnProtected: [],
    merge: 'human',
    worktreeDir: 'worktrees',
    releaseFiles: [],
  },
  usage: { contextAt: [50, 80, 90], denyAgentAt: 90, wrapUpAt: 95, sessionPct: 0, sessionUsd: 5, budgetWarnAt: 0.8 },
  autopilot: { pause5h: 80, stop7d: 90, padSeconds: 120, compactAt: 60 },
  keepalive: { seconds: 3300 },
  coord: { multiRepo: false, staleHours: 12, locks: { shared: ['phone', 'watch', 'emu-*'], local: [], ttl: {} } },
  goal: { checkTimeoutSeconds: 600 },
  models: {
    low: 'haiku',
    medium: 'sonnet',
    high: 'opus',
    forceEffort: '',
    antigravity: { low: 'flash', medium: 'inherit', high: 'pro' },
  },
  state: { status: 'STATUS.md', questions: 'QUESTIONS.md', plan: 'PLAN.md', archive: 'docs/STATUS_ARCHIVE.md' },
};

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function merge(base, over) {
  const out = {};
  for (const k of Object.keys(base)) {
    const d = base[k];
    const o = over[k];
    if (isObj(d)) out[k] = Object.keys(d).length || !isObj(o) ? merge(d, isObj(o) ? o : {}) : o;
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
    return { config: merge(DEFAULTS, {}), root: null, found: false, versionMismatch: false, configPath: null };
  }
  const candidates = [
    ['.remontoire.json', path.join(root, '.remontoire.json')],
    ['.claude/remontoire.json', path.join(root, '.claude', 'remontoire.json')],
  ];
  const hit = candidates.find(([, full]) => fs.existsSync(full));
  if (!hit) {
    return { config: merge(DEFAULTS, {}), root, found: false, versionMismatch: false, configPath: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(hit[1], 'utf8'));
    if (!isObj(parsed)) throw new Error('not an object');
    const config = merge(DEFAULTS, parsed);
    if (!VALID_HOSTS.includes(config.host)) config.host = DEFAULTS.host;
    return {
      config,
      root,
      found: true,
      versionMismatch: typeof parsed.version === 'number' && parsed.version > CONFIG_VERSION,
      configPath: hit[0],
    };
  } catch (e) {
    return { config: merge(DEFAULTS, {}), root, found: false, versionMismatch: false, configPath: null };
  }
}

function forcedEffort(config) {
  const envTier = process.env.RMT_FORCE_EFFORT;
  if (EFFORT_TIERS.includes(envTier)) return envTier;
  const cfgTier = config && config.models && config.models.forceEffort;
  return EFFORT_TIERS.includes(cfgTier) ? cfgTier : null;
}

function resolveEffort(config, requested) {
  return forcedEffort(config) || (EFFORT_TIERS.includes(requested) ? requested : 'medium');
}

function tierModels(config, host) {
  const m = (config && config.models) || {};
  const src = host === 'antigravity' ? (m.antigravity || {}) : m;
  const def = host === 'antigravity' ? DEFAULTS.models.antigravity : DEFAULTS.models;
  return {
    low: src.low || def.low,
    medium: src.medium || def.medium,
    high: src.high || def.high,
  };
}

function resolveModel(config, requested, host) {
  const tier = resolveEffort(config, requested);
  return tierModels(config, host)[tier];
}

module.exports = { CONFIG_VERSION, DEFAULTS, EFFORT_TIERS, loadConfig, forcedEffort, resolveEffort, tierModels, resolveModel };
