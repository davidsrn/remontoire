const fs = require('fs');
const path = require('path');
const { DEFAULTS, hostList } = require('./config');

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pick(obj, keyPath) {
  let cur = obj;
  for (const k of keyPath.split('.')) {
    if (!isObj(cur) || cur[k] === undefined) return undefined;
    cur = cur[k];
  }
  return cur;
}

const FROM_CONFIG = [
  ['hosts', 'hosts'],
  ['mode', 'git.mode'],
  ['base', 'git.base'],
  ['merge', 'git.merge'],
  ['plannerModel', 'models.high'],
  ['workerModel', 'models.medium'],
  ['lowModel', 'models.low'],
  ['agyHigh', 'models.antigravity.high'],
  ['agyMedium', 'models.antigravity.medium'],
  ['agyLow', 'models.antigravity.low'],
  ['archive', 'state.archive'],
  ['multiRepo', 'coord.multiRepo'],
  ['testCommand', 'goal.check'],
  ['coordination', 'coord.enabled'],
  ['stack', 'stack'],
];

function configAnswers(raw) {
  const out = {};
  for (const [key, p] of FROM_CONFIG) {
    const v = pick(raw, p);
    if (v === undefined || v === '') continue;
    if (key === 'hosts' && !(Array.isArray(v) && v.length)) continue;
    out[key] = v;
  }
  return out;
}

function defaultAnswers() {
  const out = {};
  for (const [key, p] of FROM_CONFIG) {
    const v = pick(DEFAULTS, p);
    if (v !== undefined && v !== '') out[key] = v;
  }
  return out;
}

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function unquote(s) {
  const t = s.trim();
  return /^(['"]).*\1$/.test(t) ? t.slice(1, -1) : t;
}

function ciAnswers(ci) {
  const stack = /actions\/setup-node/.test(ci) ? 'node' : /actions\/setup-python/.test(ci) ? 'python' : /actions\/setup-java/.test(ci) ? 'java' : null;
  if (!stack) return null;
  return { stack, gradle: /setup-gradle/.test(ci) };
}

function preTestFor(ci, testCommand) {
  const runs = ci.split(/^\s*- /m).map((s) => {
    const m = s.match(/^(?:\s*)run:[ \t]*(.+)$/m);
    return m ? unquote(m[1]) : null;
  });
  const i = runs.indexOf(testCommand);
  return i > 0 && runs[i - 1] ? runs[i - 1] : '';
}

function rebuildAnswers(root, rawConfig, opts = {}) {
  const raw = isObj(rawConfig) ? rawConfig : {};
  const current = configAnswers(raw);
  if (opts.testCommand) current.testCommand = opts.testCommand;
  const stored = pick(raw, 'state.templates.answers');
  const inferred = [];
  const ambiguous = [];
  let base;

  if (isObj(stored)) {
    base = { ...stored };
  } else {
    base = { ...defaultAnswers(), ...current };
    const agents = read(path.join(root, 'AGENTS.md'));
    const infer = (key, value, source) => {
      base[key] = value;
      inferred.push({ key, value, source });
    };

    if (base.testCommand === undefined) {
      const cands = [];
      if (agents) {
        const gate = agents.match(/The gate for\s+code changes is:\s*`([^`]+)`/);
        if (gate) cands.push(gate[1].trim());
        for (const m of agents.matchAll(/--check "([^"]+)"/g)) if (m[1] !== '{{testCommand}}') cands.push(m[1]);
      }
      const uniq = [...new Set(cands)];
      if (uniq.length === 1) infer('testCommand', uniq[0], 'AGENTS.md');
      else ambiguous.push({ key: 'testCommand', candidates: uniq });
    }

    if (current.coordination === undefined) {
      infer('coordination', !!agents && /^## Coordination\s*$/m.test(agents), 'AGENTS.md');
    }

    if (agents !== null) {
      const lines = agents.split(/\r?\n/);
      infer('project', lines[0].startsWith('# AGENTS.md') ? (lines[2] || '').trim() : '', 'AGENTS.md line 3');
    } else {
      infer('project', '', 'AGENTS.md missing');
    }

    const reReviewer = ['.claude', '.agents'].some((d) => fs.existsSync(path.join(root, d, 'agents', 're-reviewer.md')));
    infer('reReviewer', reReviewer, 'agents/re-reviewer.md');

    const ci = read(path.join(root, '.github', 'workflows', 'ci.yml'));
    if (ci === null) {
      infer('ci', false, 'no ci.yml');
    } else {
      const found = ciAnswers(ci);
      if (found) {
        infer('ci', true, 'ci.yml');
        if (base.stack === undefined) infer('stack', found.stack, 'ci.yml');
        if (found.gradle) infer('gradle', true, 'ci.yml');
        infer('preTest', preTestFor(ci, base.testCommand), 'ci.yml');
      } else {
        infer('ci', false, 'ci.yml stack not determinable');
      }
    }
  }

  const next = { ...base, ...current };
  base.hosts = hostList({ host: base.host, hosts: base.hosts });
  next.hosts = hostList({ host: next.host, hosts: next.hosts });
  return { base, next, inferred, ambiguous };
}

module.exports = { rebuildAnswers };
