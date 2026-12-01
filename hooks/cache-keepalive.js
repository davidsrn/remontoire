const MARK = '[cache-keepalive]';
const msg = (s, list) => MARK + ' No activity for ' + Math.round(s / 60) + ' min while background work is pending. This wake only refreshes the prompt cache.' + (list.length ? ' Pending: ' + list.join('; ') + '. If one of these is no longer needed (a polling loop whose result you already have or no longer wait for, a leftover command), stop it with TaskStop.' : '') + ' Then reply with one short line and end the turn. Do not poll, check status or start anything.\n';

function pending(t) {
  return Array.isArray(t) ? t.filter((x) => (!x || !x.status || x.status === 'running' || x.status === 'pending') && !(x && x.type === 'monitor' && /auto-armed on publish/.test(x.description || ''))) : [];
}

function describe(t) {
  const list = pending(t).filter((x) => x && x.id).map((x) => x.id + ' (' + (x.type || 'task') + (x.description ? ': ' + String(x.description).replace(/\s+/g, ' ').slice(0, 80) : '') + ')');
  return list.length > 5 ? list.slice(0, 5).concat('and ' + (list.length - 5) + ' more') : list;
}

function count(t) {
  if (Array.isArray(t)) return pending(t).length;
  if (t && typeof t === 'object') return Object.keys(t).length;
  return Number(t) || 0;
}

function size(t) {
  if (Array.isArray(t)) return t.length;
  if (t && typeof t === 'object') return Object.keys(t).length;
  return 0;
}

function explicit(l) {
  try {
    return typeof JSON.parse(require('fs').readFileSync(require('path').join(l.root, l.configPath), 'utf8')).keepalive.seconds === 'number';
  } catch (e) { return false; }
}

let raw = '';
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', () => {
  try {
    if (require('./_io').host !== 'claude') return;
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const DIR = process.env.KEEPALIVE_DIR || path.join(os.tmpdir(), 'claude-keepalive');
    const load = (f) => {
      try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return { seq: 0, wakes: 0 }; }
    };
    const save = (f, s) => {
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(f, JSON.stringify(s));
    };
    const input = JSON.parse(raw);
    const sid = String(input.session_id || '').replace(/[^\w-]/g, '');
    if (!sid || input.agent_id) return;
    const cwd = winPath(input.cwd || process.cwd());
    const loaded = loadConfig(cwd);
    const ka = loaded.config.keepalive;
    const seconds = Number(process.env.KEEPALIVE_SECONDS || ka.seconds);
    const maxWakes = Number(process.env.KEEPALIVE_MAX_WAKES || ka.maxWakes);
    const f = path.join(DIR, sid + '.json');
    const ev = input.hook_event_name;
    if (process.env.KEEPALIVE_DEBUG) fs.appendFileSync(path.join(DIR, 'debug.log'), JSON.stringify({ ev, background_tasks: input.background_tasks }) + '\n');
    const s = load(f);
    s.seq++;
    if (ev === 'UserPromptSubmit' && !String(input.prompt || '').includes(MARK)) s.wakes = 0;
    if (ev === 'Stop') s.last = { at: new Date().toISOString(), background_tasks: input.background_tasks, session_crons: input.session_crons };
    save(f, s);
    if (ev !== 'Stop' || count(input.background_tasks) + size(input.session_crons) === 0 || s.wakes >= maxWakes) return;
    if (!process.env.KEEPALIVE_SECONDS && !explicit(loaded) && require('../lib/usage').apiBilling(cwd)) return;
    const seq = s.seq;
    setTimeout(() => {
      try {
        const n = load(f);
        if (n.seq !== seq || n.wakes >= maxWakes) return;
        n.wakes++;
        n.seq++;
        save(f, n);
        process.stderr.write(msg(seconds, describe(input.background_tasks)));
        process.exitCode = 2;
      } catch (e) {}
    }, seconds * 1000);
  } catch (e) {}
});
