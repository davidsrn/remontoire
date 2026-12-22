const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { git, topLevel } = require('./git');
const { loadConfig, hostList } = require('./config');
const { usageState, apiBilling, hhmm } = require('./usage');
const { coordDir } = require('./coord');
const shared = require('./shared');
const { gitHookState, hookStale } = require('./githook');

function onPath(name) {
  const exts = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
  return String(process.env.PATH || '').split(path.delimiter).filter(Boolean).some((d) => exts.some((e) => fs.existsSync(path.join(d, name + e))));
}

function rmtRuns() {
  const r = spawnSync('rmt', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32', timeout: 8000 });
  return !r.error && r.status === 0;
}

function ghAuth(cwd) {
  const gh = process.env.RMT_GH || 'gh';
  const isScript = gh.endsWith('.js');
  const args = ['auth', 'status'];
  const r = spawnSync(isScript ? process.execPath : gh, isScript ? [gh, ...args] : args, {
    cwd,
    encoding: 'utf8',
    timeout: Number(process.env.RMT_GH_TIMEOUT_MS) || 8000,
  });
  if (r.error) return { ok: false, detail: r.error.code === 'ENOENT' ? 'gh not found' : 'gh failed: ' + r.error.message };
  return r.status === 0 ? { ok: true, detail: 'authenticated' } : { ok: false, detail: 'not authenticated, run gh auth login' };
}

function writable(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  fs.accessSync(d, fs.constants.W_OK);
  return d;
}

function oldPluginId(cwd) {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const top = topLevel(cwd);
  const found = [];
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  };
  const scan = (f, fn) => {
    const j = read(f);
    const what = j && typeof j === 'object' ? fn(j) : [];
    if (what.length) found.push(f + ' (' + what.join(', ') + ')');
  };
  const old = (o) => Object.keys(o && typeof o === 'object' ? o : {}).filter((k) => k.startsWith('remontoire@'));
  const settings = (j) => [
    ...old(j.enabledPlugins).map((k) => 'enabledPlugins ' + k),
    ...['allow', 'ask', 'deny'].flatMap((k) => (Array.isArray(j.permissions && j.permissions[k]) ? j.permissions[k] : []).filter((s) => typeof s === 'string' && s.includes('remontoire:')).map((s) => 'permission ' + s)),
  ];
  scan(path.join(dir, 'settings.json'), settings);
  scan(path.join(dir, 'plugins', 'installed_plugins.json'), (j) => old(j.plugins).map((k) => 'plugins ' + k));
  scan(path.join(top, '.claude', 'settings.json'), settings);
  scan(path.join(top, '.claude', 'settings.local.json'), settings);
  return found;
}

async function checks(cwd) {
  const out = [];
  const add = async (name, fn) => {
    try {
      const r = await fn();
      if (r) out.push({ name, ok: r.ok, detail: r.detail });
    } catch (e) {
      out.push({ name, ok: false, detail: e.message });
    }
  };

  let cfg = null;

  await add('node', () => {
    const major = Number(process.versions.node.split('.')[0]);
    return { ok: major >= 22, detail: process.versions.node + (major >= 22 ? '' : ' (need >= 22)') };
  });
  await add('git repo', () => ({ ok: true, detail: topLevel(cwd) }));
  await add('config', () => {
    cfg = loadConfig(cwd);
    if (!cfg.found) return { ok: false, detail: 'missing or invalid .remontoire.json, run /workflow-init' };
    if (cfg.versionMismatch) return { ok: false, detail: 'config version is newer than this plugin, update remontoire' };
    return { ok: true, detail: 'mode ' + cfg.config.git.mode };
  });
  await add('status file', () => {
    if (!cfg || !cfg.found) return null;
    const sf = require('./statusfile');
    const model = sf.readModel(shared.mainRoot(cwd), cfg.config);
    if (!model) return null;
    const f = sf.findings(model, sf.caps(cfg.config));
    return f.length ? { ok: false, detail: f.join('; ') + ', run rmt status tidy' } : { ok: true, detail: 'clean' };
  });
  await add('AGENTS.md handoff text', () => {
    if (!cfg || !cfg.found) return null;
    const p = path.join(shared.mainRoot(cwd), 'AGENTS.md');
    if (!fs.existsSync(p)) return null;
    const t = fs.readFileSync(p, 'utf8');
    if (t.includes('write a handoff of at most 5 lines') || t.includes('more than 30 dated lines')) {
      return { ok: false, detail: 'old hand-edit STATUS rules; replace with the text printed by rmt doctor --agents-text, or run /rmt:upgrade' };
    }
    return { ok: true, detail: 'current' };
  });
  await add('base branch', () => {
    if (!cfg || !cfg.found) return null;
    const base = cfg.config.git.base;
    for (const ref of ['refs/heads/' + base, 'refs/remotes/origin/' + base]) {
      try {
        git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
        return { ok: true, detail: base };
      } catch {}
    }
    return { ok: false, detail: base + ' does not exist, run git branch ' + base };
  });
  await add('usage', async () => {
    if (cfg && cfg.found && !hostList(cfg.config).includes('claude')) return null;
    const s = await usageState();
    if (s.kind === 'ok') return { ok: true, detail: 'readable' };
    if (s.kind === 'stale') return { ok: true, detail: 'readable (endpoint failing, last reading ' + Math.round((Date.now() - s.at) / 60000) + ' min old)' };
    if (s.kind === 'limited') return { ok: false, detail: 'usage endpoint failing (' + s.error + ')' + (s.blockedUntil > Date.now() ? ', retry after ' + hhmm(s.blockedUntil) : '') };
    const api = apiBilling(cwd);
    if (api) return { ok: false, detail: 'API billing (' + api + '): usage limits and autopilot do not apply' };
    return { ok: false, detail: 'no usage data; credentials path tried: ' + path.join(os.homedir(), '.claude', '.credentials.json') };
  });
  await add('budget', async () => {
    if (cfg && cfg.found && !hostList(cfg.config).includes('claude')) return null;
    const budget = require('./budget');
    const sid = require('./autopilot').sessionId();
    const m = budget.mode(cwd);
    const limit = loadConfig(cwd).config.usage[m === 'usd' ? 'sessionUsd' : 'sessionPct'];
    if (!(limit > 0)) return { ok: true, detail: 'off' };
    if (!sid) return { ok: true, detail: m + ' limit ' + budget.fmt(m, limit) + ' (no session id, spend not checked)' };
    const s = await budget.state(cwd, sid);
    if (s.level === 'unmeasured') return { ok: false, detail: m + ' unmeasured (usd: install the status line, rmt statusline; pct: no usage reading)' };
    return { ok: true, detail: budget.describe(s) };
  });
  await add('gh', () => {
    if (!cfg || !cfg.root || !['pr', 'gitflow'].includes(cfg.config.git.mode)) return null;
    return ghAuth(cwd);
  });
  await add('coord dir', () => {
    const d = coordDir(cwd);
    writable(d);
    return { ok: true, detail: d };
  });
  await add('plugin version', () => {
    const rootP = path.join(__dirname, '..', 'plugin.json');
    const claudeP = path.join(__dirname, '..', '.claude-plugin', 'plugin.json');
    const p = JSON.parse(fs.readFileSync(fs.existsSync(rootP) ? rootP : claudeP, 'utf8'));
    const v = String(p.version);
    if (cfg && cfg.found && !hostList(cfg.config).includes('claude')) return { ok: true, detail: v };
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    let j = null;
    try {
      j = JSON.parse(fs.readFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), 'utf8'));
    } catch {}
    const all = j && typeof j === 'object' ? (j.plugins && typeof j.plugins === 'object' ? j.plugins : j) : {};
    const key = Object.keys(all).find((k) => /^(rmt|remontoire)@/.test(k));
    const entry = key && (Array.isArray(all[key]) ? all[key][0] : all[key]);
    if (!entry || typeof entry !== 'object') return { ok: true, detail: v };
    const id = 'rmt@' + key.split('@')[1];
    if (entry.version !== undefined && String(entry.version) !== v) return { ok: false, detail: 'installed plugin ' + entry.version + ', rmt ' + v + ': run /plugin update ' + id + ' (or reinstall), then restart the session' };
    let head = null;
    try {
      if (!git(path.join(__dirname, '..'), ['rev-parse', '--show-prefix'])) head = git(path.join(__dirname, '..'), ['rev-parse', 'HEAD']);
    } catch {}
    const sha = typeof entry.gitCommitSha === 'string' ? entry.gitCommitSha : '';
    if (head && sha && !head.startsWith(sha) && !sha.startsWith(head)) return { ok: false, detail: 'installed plugin at ' + sha.slice(0, 7) + ', rmt at ' + head.slice(0, 7) + ' (same version ' + v + '): bump the version or reinstall the plugin, then restart the session' };
    return { ok: true, detail: v };
  });
  await add('plugin id', () => {
    if (cfg && cfg.found && !hostList(cfg.config).includes('claude')) return null;
    const found = oldPluginId(cwd);
    if (!found.length) return { ok: true, detail: 'rmt' };
    const all = found.join('; ');
    const id = /remontoire@([^\s,)]+)/.exec(all);
    const perm = /permission /.test(all);
    const hints = [];
    if (id) hints.push('/plugin uninstall remontoire@' + id[1] + ', then /plugin install rmt@' + id[1]);
    if (perm) hints.push('rename remontoire: permission rules to rmt:');
    return { ok: false, detail: 'old plugin id in ' + all + (hints.length ? ': ' + hints.join('; ') : '') };
  });
  await add('antigravity plugin', () => {
    if (cfg && cfg.found && !hostList(cfg.config).includes('antigravity')) return null;
    const st = require('./agy').inspect();
    if (st.state === 'absent') return null;
    if (st.state === 'link') return { ok: false, detail: 'Antigravity skips hooks behind a link; run rmt agy install' };
    if (st.state === 'not-dir') return { ok: false, detail: 'not a directory; run rmt agy install' };
    if (st.state === 'invalid') return { ok: false, detail: 'missing or invalid plugin.json; run rmt agy install' };
    const own = require('../package.json').version;
    if (st.version !== own) return { ok: false, detail: 'installed ' + st.version + ', rmt ' + own + '; run rmt agy install' };
    return { ok: true, detail: st.version };
  });
  await add('git hook', () => {
    const s = gitHookState(topLevel(cwd));
    if (s.state === 'missing') return { ok: false, detail: 'no commit-msg hook at ' + s.path + ', run rmt init' };
    if (s.state === 'ours') {
      if (hookStale(s.path)) return { ok: false, detail: 'commit-msg hook is outdated, run rmt init' };
      if (!onPath('rmt')) return { ok: false, detail: 'rmt not on PATH, the hook at ' + s.path + ' does nothing without it' };
      return rmtRuns() ? { ok: true, detail: s.path } : { ok: false, detail: 'rmt on PATH does not run (dangling shim?), reinstall: npm install -g remontoire' };
    }
    if (fs.readFileSync(s.path, 'utf8').includes('rmt guard-commit')) return { ok: true, detail: s.path };
    return { ok: false, detail: 'foreign commit-msg hook at ' + s.path + ' does not call rmt guard-commit, run rmt init' };
  });
  await add('multi-repo', () => {
    if (!shared.multiRepoOn(cwd)) return { ok: true, detail: 'off' };
    const d = shared.sharedDir();
    writable(d);
    return { ok: true, detail: 'on (shared dir ' + d + ')' };
  });
  await add('local hooks', () => {
    if (!cfg || !cfg.root) return null;
    const st = require('./notify').localConfigStatus(shared.mainRoot(cwd));
    if (st.state === 'absent' || st.state === 'ok') return null;
    if (st.state === 'tracked') {
      return { ok: false, detail: '.remontoire.local.json is tracked in git (ignored for safety); run git rm --cached .remontoire.local.json and add it to .gitignore' };
    }
    if (st.state === 'unignored') {
      return { ok: false, detail: '.remontoire.local.json is not git-ignored (ignored until added to .gitignore or .git/info/exclude)' };
    }
    return { ok: false, detail: 'invalid JSON in .remontoire.local.json' };
  });
  await add('private notes', () => {
    if (!cfg || !cfg.found || !cfg.config.state.private) return null;
    const { privateEntries, untrackHint } = require('./init');
    const top = shared.mainRoot(cwd);
    const entries = privateEntries(cfg.config.state);
    const tracked = entries.filter((e) => git(top, ['ls-files', '--', e]) !== '');
    if (tracked.length) return { ok: false, detail: tracked.join(', ') + ' tracked in git; run ' + untrackHint(tracked) };
    const open = entries.filter((e) => spawnSync('git', ['-C', top, 'check-ignore', '-q', '--', e]).status !== 0);
    if (open.length) return { ok: false, detail: open.join(', ') + ' not ignored, run rmt init' };
    return { ok: true, detail: entries.length + ' paths ignored' };
  });
  await add('templates', () => {
    if (!cfg || !cfg.found) return null;
    const v = cfg.config.state.templates && cfg.config.state.templates.version;
    if (!v) return { ok: true, detail: 'unknown version, run /rmt:upgrade' };
    const pkg = require('../package.json').version;
    if (v === pkg) return { ok: true, detail: 'current' };
    if (require('./config').compareVersions(v, pkg) > 0) return { ok: true, detail: 'from ' + v + ', newer than this plugin; update the plugin' };
    return { ok: true, detail: 'from ' + v + ', run /rmt:upgrade' };
  });
  for (const kind of ['onNotify', 'onStop']) {
    await add(kind, () => {
      const h = require('./notify').resolveHook(kind, cwd);
      return h ? { ok: true, detail: 'configured (' + h.source + ')' } : null;
    });
  }
  try {
    const D = coordDir(cwd);
    const state = require('./broadcast').stateDir();
    const names = new Map();
    for (const sid of fs.readdirSync(path.join(D, 'sids'))) {
      let who = '';
      try {
        who = fs.readFileSync(path.join(D, 'sids', sid), 'utf8').trim();
      } catch {}
      if (!who || !fs.existsSync(path.join(D, 'sessions', who))) continue;
      names.set(who, (names.get(who) || []).concat(sid));
    }
    for (const [who, sids] of names) {
      if (sids.some((sid) => ['.seen', '.base', '.seq'].some((x) => fs.existsSync(path.join(state, sid + x))))) continue;
      out.push({ name: 'session hooks', ok: true, warn: true, detail: who + ': no remontoire hook has run in this session; its harness is not loading the plugin hooks (no brief, broadcasts or commit guard)' });
    }
    if (names.size && !out.some((c) => c.warn)) out.push({ name: 'session hooks', ok: true, detail: 'all ' + names.size + ' board sessions have run a hook' });
  } catch {}
  return out;
}

async function main(argv) {
  if ((argv || []).includes('--agents-text')) {
    console.log(require('./statusfile').AGENTS_STATUS_TEXT);
    return 0;
  }
  let list;
  try {
    list = await checks(process.cwd());
  } catch (e) {
    list = [{ name: 'doctor', ok: false, detail: e.message }];
  }
  for (const c of list) console.log((c.warn ? 'WARN ' : c.ok ? 'OK   ' : 'FAIL ') + c.name + ': ' + c.detail);
  return list.every((c) => c.ok) ? 0 : 1;
}

module.exports = { checks, main };
