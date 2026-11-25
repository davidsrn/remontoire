const MARK = '[autopilot-resume]';
const MSG = MARK + ' The 5h usage window has reset. Continue the plan unattended: check git status and running workers, re-read STATUS.md and PLAN.md as in AGENTS.md "Every run", then pick up where the handoff left off.\n';

let raw = '';
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', async () => {
  try {
    const fs = require('fs');
    const path = require('path');
    const ap = require('../lib/autopilot');
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const loadSeq = (f) => {
      try { return Number(fs.readFileSync(f, 'utf8')) || 0; } catch (e) { return 0; }
    };
    const input = JSON.parse(raw);
    const sid = String(input.session_id || '').replace(/[^\w-]/g, '');
    if (!sid || input.agent_id) return;
    const cwd = winPath(input.cwd || process.cwd());
    if (!loadConfig(cwd).found) return;
    const L = ap.limits(cwd);
    const f = path.join(ap.DIR, sid + '.seq');
    fs.mkdirSync(ap.DIR, { recursive: true });
    const seq = loadSeq(f) + 1;
    fs.writeFileSync(f, String(seq));
    if (input.hook_event_name !== 'Stop' || !ap.isOn(sid)) return;
    const budget = require('../lib/budget');
    const spent = async (r) => (await budget.state(cwd, sid, r)).level === 'spent';
    const done = () => !!require('../lib/goal').readGoal(sid)?.doneAt;
    if (done()) return;
    const u = await ap.usage();
    if (ap.pct(u.seven_day) >= L.limit7d || ap.pct(u.five_hour) < L.limit5h || !u.five_hour.resets_at) return;
    if ((await spent(u)) || done()) return;
    setTimeout(async () => {
      try {
        if (loadSeq(f) !== seq || !ap.isOn(sid)) return;
        const now = await ap.usage();
        if (ap.pct(now.seven_day) >= L.limit7d || (await spent(now)) || done()) return;
        if (loadSeq(f) !== seq) return;
        fs.writeFileSync(f, String(seq + 1));
        process.stderr.write(MSG);
        process.exitCode = 2;
      } catch (e) {}
    }, ap.msUntilReset(u.five_hour, L.padMs));
  } catch (e) {}
});
