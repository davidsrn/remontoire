const MARK = '[cache-keepalive]';
const msg = (s) => MARK + ' No activity for ' + Math.round(s / 60) + ' min while background work is pending. This wake only refreshes the prompt cache: reply with one short line and end the turn. Do not poll, check status or start anything.\n';
const MAX_WAKES = 3;

function count(t) {
  if (Array.isArray(t)) return t.filter((x) => !x || !x.status || x.status === 'running' || x.status === 'pending').length;
  if (t && typeof t === 'object') return Object.keys(t).length;
  return Number(t) || 0;
}

let raw = '';
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', () => {
  try {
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
    const seconds = Number(process.env.KEEPALIVE_SECONDS || loadConfig(winPath(input.cwd || process.cwd())).config.keepalive.seconds);
    const f = path.join(DIR, sid + '.json');
    const ev = input.hook_event_name;
    if (process.env.KEEPALIVE_DEBUG) fs.appendFileSync(path.join(DIR, 'debug.log'), JSON.stringify({ ev, background_tasks: input.background_tasks }) + '\n');
    const s = load(f);
    s.seq++;
    if (ev === 'UserPromptSubmit' && !String(input.prompt || '').includes(MARK)) s.wakes = 0;
    save(f, s);
    if (ev !== 'Stop' || count(input.background_tasks) === 0 || s.wakes >= MAX_WAKES) return;
    const seq = s.seq;
    setTimeout(() => {
      try {
        const n = load(f);
        if (n.seq !== seq || n.wakes >= MAX_WAKES) return;
        n.wakes++;
        n.seq++;
        save(f, n);
        process.stderr.write(msg(seconds));
        process.exitCode = 2;
      } catch (e) {}
    }, seconds * 1000);
  } catch (e) {}
});
