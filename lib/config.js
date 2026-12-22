const fs = require('fs');
const path = require('path');
const { topLevel } = require('./git');

const CONFIG_VERSION = 1;
const VALID_HOSTS = ['claude', 'antigravity', 'both'];
const HOSTS = ['claude', 'antigravity', 'codex', 'cursor', 'copilot'];
const EFFORT_TIERS = ['low', 'medium', 'high'];
const AGY_SUBAGENT_MODELS = ['inherit', 'flash_lite', 'flash', 'pro'];

const PROTECTED_CONFIGS = [
  '**/.eslintrc*', '**/eslint.config.*',
  '**/.prettierrc*', '**/prettier.config.*',
  '**/biome.json', '**/biome.jsonc',
  '**/ruff.toml', '**/.ruff.toml',
  '**/.flake8',
  '**/.stylelintrc*', '**/stylelint.config.*',
  '**/.editorconfig',
];

const DEFAULTS = {
  version: CONFIG_VERSION,
  host: 'both',
  hosts: [],
  stack: '',
  git: {
    mode: 'pr',
    base: 'main',
    protected: ['main'],
    allowOnProtected: [],
    merge: 'human',
    worktreeDir: 'worktrees',
    releaseFiles: [],
    branchPrefix: '',
    idleBranchDays: 7,
  },
  usage: { contextAt: [50, 80, 90], denyAgentAt: 90, wrapUpAt: 95, sessionPct: 0, sessionUsd: 5, budgetWarnAt: 0.8 },
  autopilot: { pause5h: 80, stop7d: 90, padSeconds: 120, compactAt: 60 },
  keepalive: { seconds: 3300, maxWakes: 3, idleWakes: 0 },
  coord: { enabled: false, multiRepo: false, staleHours: 12, locks: { shared: ['phone', 'watch', 'emu-*'], local: [], ttl: {} } },
  goal: { check: '', checkTimeoutSeconds: 600 },
  gate: { parallel: false },
  models: {
    low: 'haiku',
    medium: 'sonnet',
    high: 'opus',
    forceEffort: '',
    antigravity: { low: 'flash', medium: 'inherit', high: 'pro' },
  },
  guard: { protectConfigs: false, secrets: true, secretsAllow: [] },
  hooks: { disabled: [] },
  state: { status: 'STATUS.md', questions: 'QUESTIONS.md', plan: 'PLAN.md', archive: 'docs/STATUS_ARCHIVE.md', private: false, supersedeHandoffs: true, maxHandoffs: 5, maxDated: 30, templates: {}, templateHashes: {} },
};

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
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
    if (isObj(parsed.guard) && isStringArray(parsed.guard.protectConfigs)) config.guard.protectConfigs = parsed.guard.protectConfigs;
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
  const pick = (k) => {
    const v = src[k];
    if (host === 'antigravity') return AGY_SUBAGENT_MODELS.includes(v) ? v : def[k];
    return v || def[k];
  };
  return {
    low: pick('low'),
    medium: pick('medium'),
    high: pick('high'),
  };
}

function hostList(config) {
  const listed = config && Array.isArray(config.hosts) ? config.hosts.filter((h) => HOSTS.includes(h)) : [];
  if (listed.length) return [...new Set(listed)];
  const host = config && config.host;
  return host === 'claude' || host === 'antigravity' ? [host] : ['claude', 'antigravity'];
}

function compareVersions(a, b) {
  const x = String(a).split('-')[0].split('.').map(Number);
  const y = String(b).split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

function hasModelTable(host) {
  return host === 'claude' || host === 'antigravity';
}

function resolveModel(config, requested, host) {
  const tier = resolveEffort(config, requested);
  return tierModels(config, host)[tier];
}

module.exports = { CONFIG_VERSION, DEFAULTS, PROTECTED_CONFIGS, EFFORT_TIERS, AGY_SUBAGENT_MODELS, HOSTS, hostList, compareVersions, hasModelTable, loadConfig, forcedEffort, resolveEffort, tierModels, resolveModel };

function leafKeys(obj, prefix = '') {
  const out = [];
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (isObj(v) && Object.keys(v).length) out.push(...leafKeys(v, prefix + k + '.'));
    else out.push(prefix + k);
  }
  return out;
}

function getPath(obj, key) {
  let cur = obj;
  for (const k of key.split('.')) {
    if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return { found: false };
    cur = cur[k];
  }
  return { found: true, value: cur };
}

function typeOf(v) {
  return Array.isArray(v) ? 'array' : isObj(v) ? 'object' : typeof v;
}

function configFile(root) {
  for (const rel of ['.remontoire.json', path.join('.claude', 'remontoire.json')]) {
    const full = path.join(root, rel);
    if (fs.existsSync(full)) return full;
  }
  return path.join(root, '.remontoire.json');
}

function readRaw(file) {
  if (!fs.existsSync(file)) return {};
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isObj(parsed)) throw new Error('not an object');
  return parsed;
}

function parseValue(raw, expected) {
  let v;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    if (expected === 'array') return raw.split(',').map((x) => x.trim()).filter(Boolean);
    return raw;
  }
  return expected === 'string' && typeof v !== 'string' ? raw : v;
}

function validate(key, value) {
  const def = getPath(DEFAULTS, key);
  if (!def.found) {
    const parent = key.split('.').slice(0, -1).join('.');
    const anc = parent ? getPath(DEFAULTS, parent) : { found: false };
    if (anc.found && isObj(anc.value) && !Object.keys(anc.value).length) return null;
    return 'unknown key: ' + key;
  }
  if (key === 'guard.protectConfigs') return typeof value === 'boolean' || isStringArray(value) ? null : key + ' must be true, false or an array of strings';
  const want = typeOf(def.value);
  if (typeOf(value) !== want) return key + ' must be a ' + want;
  if (want === 'number' && !Number.isFinite(value)) return key + ' must be a finite number';
  if (want === 'array' && def.value.length && !value.every((x) => typeof x === typeof def.value[0])) {
    return key + ' must be an array of ' + typeof def.value[0] + 's';
  }
  if (key === 'hooks.disabled' && !value.every((x) => typeof x === 'string')) return key + ' must be an array of strings';
  if (key === 'hosts' && !value.every((x) => HOSTS.includes(x))) return key + ' entries must be one of: ' + HOSTS.join(', ');
  if (key === 'models.forceEffort' && value !== '' && !EFFORT_TIERS.includes(value)) return key + ' must be one of: "", ' + EFFORT_TIERS.join(', ');
  if (/^models\.antigravity\.(low|medium|high)$/.test(key) && !AGY_SUBAGENT_MODELS.includes(value)) {
    return key + ' must be one of: ' + AGY_SUBAGENT_MODELS.join(', ');
  }
  if (key === 'host' && !VALID_HOSTS.includes(value)) return key + ' must be one of: ' + VALID_HOSTS.join(', ');
  return null;
}

function usageError(msg) {
  console.error('rmt config: ' + msg);
  console.error('Usage: rmt config [show | get <key> | set <key> <value> | unset <key>]');
  return 2;
}

function writeRaw(file, raw) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
}

async function main(argv) {
  const sub = argv[0] === undefined ? 'show' : argv[0];
  if (!['show', 'get', 'set', 'unset'].includes(sub)) return usageError('unknown subcommand: ' + sub);
  const arity = { show: 0, get: 1, set: 2, unset: 1 }[sub];
  if (argv.slice(1).length !== arity) return usageError(sub + ' takes ' + arity + ' argument' + (arity === 1 ? '' : 's'));
  const { config, root } = loadConfig(process.cwd());
  if (!root) {
    console.error('rmt config: not inside a git repository');
    return 3;
  }
  const file = configFile(root);
  let raw;
  try {
    raw = readRaw(file);
  } catch (e) {
    console.error('rmt config: cannot read ' + path.relative(root, file) + ': ' + e.message);
    return 2;
  }
  const key = argv[1];
  if (sub === 'show') {
    const defKeys = leafKeys(DEFAULTS);
    const rows = defKeys.map((k) => {
      const inFile = getPath(raw, k).found;
      return [k, JSON.stringify(getPath(config, k).value), inFile ? 'file' : 'default'];
    });
    const extra = leafKeys(raw).filter((k) => !defKeys.includes(k) && !defKeys.some((d) => k.startsWith(d + '.')));
    for (const k of extra) rows.push([k, JSON.stringify(getPath(raw, k).value), 'file (not in defaults)']);
    for (const [k, v, src] of rows) console.log(k + ' = ' + v + '  [' + src + ']');
    return 0;
  }
  if (sub === 'get') {
    const fromFile = getPath(raw, key);
    const eff = getPath(config, key);
    if (!eff.found && !fromFile.found) return usageError('unknown key: ' + key);
    console.log(JSON.stringify(fromFile.found && !eff.found ? fromFile.value : eff.value));
    return 0;
  }
  const parts = key.split('.');
  if (sub === 'set') {
    const def = getPath(DEFAULTS, key);
    const value = parseValue(argv[2], def.found ? typeOf(def.value) : null);
    const err = validate(key, value);
    if (err) return usageError(err);
    let cur = raw;
    for (const p of parts.slice(0, -1)) {
      if (!isObj(cur[p])) cur[p] = {};
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
    writeRaw(file, raw);
    console.log(key + ' = ' + JSON.stringify(value) + '  [' + path.relative(root, file).split(path.sep).join('/') + ']');
    return 0;
  }
  if (!getPath(raw, key).found) {
    console.log(key + ' not set in file');
    return 0;
  }
  const chain = [raw];
  for (const p of parts.slice(0, -1)) chain.push(chain[chain.length - 1][p]);
  delete chain[chain.length - 1][parts[parts.length - 1]];
  for (let i = chain.length - 1; i > 0 && !Object.keys(chain[i]).length; i--) delete chain[i - 1][parts[i - 1]];
  writeRaw(file, raw);
  console.log(key + ' removed; effective value ' + JSON.stringify(getPath(loadConfig(root).config, key).value));
  return 0;
}

module.exports.main = main;
