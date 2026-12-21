const MARK = '[autopilot-resume]';
const MSG = MARK + ' The 5h usage window has reset. Continue the plan unattended: check git status and running workers, re-read STATUS.md and PLAN.md as in AGENTS.md "Every run", then pick up where the handoff left off.\n';
const NO_PROGRESS = 'Nothing in the repo changed since the last wake. If you are stuck, write what blocks you to QUESTIONS.md and set STATUS.md line 1 to BLOCKED. If nothing changes this time either, autopilot will not wake you again.\n';

let raw = '';
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', async () => {
  try {
    if (require('./_io').host !== 'claude') return;
    if (require('./_io').disabled(raw)) return;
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
    const wakeFile = path.join(ap.DIR, sid + '.wake');
    const pauseFile = path.join(ap.DIR, sid + '.pause');
    const readWake = () => {
      try { return JSON.parse(fs.readFileSync(wakeFile, 'utf8')); } catch (e) { return {}; }
    };
    const logWake = (patch) => {
      try { fs.writeFileSync(wakeFile, JSON.stringify({ ...readWake(), ...patch })); } catch (e) {}
    };
    const cancelled = (reason) => logWake({ cancelledAt: new Date().toISOString(), reason });
    const seq = loadSeq(f) + 1;
    fs.writeFileSync(f, String(seq));
    const pending = readWake();
    if (pending.fireAt && !pending.firedAt && !pending.cancelledAt) cancelled('superseded by ' + input.hook_event_name + ' hook');
    const marker = path.join(ap.DIR, sid + '.usage-paused');
    if (input.hook_event_name === 'UserPromptSubmit' && !/<task-notification>|Subagent hand-back/.test(input.prompt || '') && !String(input.prompt || '').includes(MARK)) {
      try { fs.unlinkSync(marker); } catch (e) {}
      if (!/\[(cache-keepalive|broadcast [\w-]+ [^\]]+)\]/.test(input.prompt || '')) {
        try { fs.unlinkSync(path.join(ap.DIR, sid + '.progress')); } catch (e) {}
      }
    }
    if (input.hook_event_name !== 'Stop' || !ap.isOn(sid)) return;
    const budget = require('../lib/budget');
    const spent = async (r) => (await budget.state(cwd, sid, r)).level === 'spent';
    const done = () => !!require('../lib/goal').readGoal(sid)?.doneAt;
    if (done()) return;
    const { usageState } = require('../lib/usage');
    const events = require('../lib/events');
    const { fireNotify, pendingTasks } = require('../lib/notify');
    const busy = pendingTasks(input.background_tasks).length > 0;
    const waitReset = (u) => {
      const until = new Date(Math.round(new Date(u.five_hour.resets_at).getTime() / 60000) * 60000).toISOString();
      if (events.last(sid, 'pause')?.until !== until) events.log(cwd, sid, 'pause', { until });
      const ms = ap.msUntilReset(u.five_hour, L.padMs);
      const mine = new Date().toISOString();
      logWake({ scheduledAt: mine, fireAt: new Date(Date.now() + ms).toISOString(), firedAt: undefined, cancelledAt: undefined, reason: undefined });
      const late = (reason) => {
        if (readWake().scheduledAt === mine && !readWake().cancelledAt) cancelled(reason);
      };
      setTimeout(async () => {
        try {
          if (loadSeq(f) !== seq) return late('superseded by a later hook run');
          if (!ap.isOn(sid)) return late('autopilot off');
          const s = await usageState();
          if (s.kind === 'unavailable') return late('usage unavailable');
          if (s.kind !== 'ok') {
            fs.writeFileSync(marker, 'x');
            return await resumeLoop();
          }
          const now = s.data;
          if (ap.pct(now.seven_day) >= L.limit7d || (await spent(now)) || done()) return late('weekly limit, budget spent or goal done');
          if (loadSeq(f) !== seq) return late('superseded by a later hook run');
          const same = require('../lib/progress').check(cwd, sid, busy);
          if (same >= 2) {
            late('no progress after two wakes');
            events.log(cwd, sid, 'stalled');
            return await fireNotify(cwd, sid, 'stalled', mine);
          }
          fs.writeFileSync(f, String(seq + 1));
          events.log(cwd, sid, 'wake');
          logWake({ firedAt: new Date().toISOString() });
          try { fs.unlinkSync(pauseFile); } catch (e) {}
          process.stderr.write(same ? MSG + NO_PROGRESS : MSG);
          process.exitCode = 2;
        } catch (e) {}
      }, ms);
    };
    const resumeLoop = async () => {
      const deadline = Date.now() + 5.5 * 3600000;
      while (Date.now() < deadline) {
        const s = await usageState();
        if (s.kind === 'unavailable') return;
        if (s.kind === 'ok') {
          try { fs.unlinkSync(marker); } catch (e) {}
          const d = s.data;
          if (ap.pct(d.seven_day) >= L.limit7d || (await spent(d)) || done()) return;
          if (ap.pct(d.five_hour) >= L.limit5h && d.five_hour.resets_at) return waitReset(d);
          if (loadSeq(f) !== seq || !ap.isOn(sid)) return;
          fs.writeFileSync(f, String(seq + 1));
          events.log(cwd, sid, 'wake');
          process.stderr.write(MARK + ' Usage endpoint answering again. Continue the plan unattended: check git status and running workers, re-read STATUS.md and PLAN.md as in AGENTS.md "Every run", then pick up where the handoff left off.\n');
          process.exitCode = 2;
          return;
        }
        const wait = Math.max(Math.max(s.blockedUntil || 0, Date.now()) + 1000 - Date.now(), 1000);
        await new Promise((r) => setTimeout(r, wait));
        if (loadSeq(f) !== seq || !ap.isOn(sid)) return;
      }
    };
    if (fs.existsSync(marker)) return await resumeLoop();
    const u = await ap.usage();
    let pause = null;
    try { pause = JSON.parse(fs.readFileSync(pauseFile, 'utf8')); } catch (e) {}
    if (pause && pause.kind === '5h' && new Date(pause.until).getTime() > Date.now() && ap.pct(u.seven_day) < L.limit7d) {
      if ((await spent(u)) || done()) return;
      return waitReset({ ...u, five_hour: { ...u.five_hour, resets_at: pause.until } });
    }
    if (ap.pct(u.seven_day) >= L.limit7d || ap.pct(u.five_hour) < L.limit5h || !u.five_hour.resets_at) return;
    if ((await spent(u)) || done()) return;
    waitReset(u);
  } catch (e) {}
});
