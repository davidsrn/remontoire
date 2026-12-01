const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { commonDir } = require('./git');
const { loadConfig, DEFAULTS } = require('./config');
const { match } = require('./glob');

function sharedDir(env = process.env) {
  return env.RMT_SHARED_DIR || path.join(os.homedir(), '.remontoire', 'coord');
}

function mainRoot(cwd) {
  const root = path.dirname(commonDir(cwd));
  try {
    return fs.realpathSync.native(root);
  } catch (e) {
    return root;
  }
}

function multiRepoOn(cwd) {
  try {
    return loadConfig(mainRoot(cwd)).config.coord.multiRepo === true;
  } catch (e) {
    return false;
  }
}

function repoInfo(cwd) {
  const root = mainRoot(cwd);
  const name = path.basename(root);
  const hash = crypto.createHash('sha1').update(root).digest('hex').slice(0, 6);
  return { name, key: name + '-' + hash, root };
}

function isShared(res, cwd) {
  if (res.startsWith('task-') || res === 'status-md') return false;
  let list = DEFAULTS.coord.locks.shared;
  if (cwd) {
    try {
      list = loadConfig(mainRoot(cwd)).config.coord.locks.shared;
    } catch (e) {}
  }
  return list.some((g) => match(g, res));
}

function qualify(cwd, who) {
  return repoInfo(cwd).key + '--' + who;
}

function display(q) {
  const i = q.indexOf('--');
  const key = i < 0 ? q : q.slice(0, i);
  const who = i < 0 ? '' : q.slice(i + 2);
  return key.replace(/-[0-9a-f]{6}$/, '') + '/' + who;
}

function sessionFile(cwd, who, env = process.env) {
  return path.join(sharedDir(env), 'sessions', qualify(cwd, who) + '.json');
}

function register(cwd, who, what, env = process.env) {
  const { name, key, root } = repoInfo(cwd);
  fs.mkdirSync(path.join(sharedDir(env), 'sessions'), { recursive: true });
  fs.writeFileSync(sessionFile(cwd, who, env), JSON.stringify({ key, name, root, who, what, cwd, at: new Date().toISOString() }) + '\n');
}

function touch(cwd, who, env = process.env) {
  const f = sessionFile(cwd, who, env);
  try {
    const v = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(f, JSON.stringify({ ...v, at: new Date().toISOString() }) + '\n');
  } catch (e) {}
}

function unregister(cwd, who, env = process.env) {
  fs.rmSync(sessionFile(cwd, who, env), { force: true });
}

function entries(env = process.env) {
  const dir = path.join(sharedDir(env), 'sessions');
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch (e) {
    return [];
  }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const v = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (v && typeof v === 'object') out.push(v);
    } catch (e) {}
  }
  return out;
}

function setMultiRepo(cwd, on) {
  const root = mainRoot(cwd);
  const file = ['.remontoire.json', path.join('.claude', 'remontoire.json')].map((f) => path.join(root, f)).find((f) => fs.existsSync(f));
  if (!file) throw new Error('no config: run /workflow-init');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const coord = json.coord !== null && typeof json.coord === 'object' && !Array.isArray(json.coord) ? json.coord : {};
  json.coord = { ...coord, multiRepo: on };
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  return file;
}

module.exports = { sharedDir, mainRoot, multiRepoOn, repoInfo, isShared, qualify, display, register, touch, unregister, entries, setMultiRepo };
