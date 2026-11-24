let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  try {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const bc = require('../lib/broadcast');
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const STATE = process.env.BROADCAST_STATE || path.join(os.tmpdir(), 'claude-broadcast');
    const POLL_MS = Number(process.env.BROADCAST_POLL_SECONDS || 5) * 1000;
    const rd = (f) => {
      try { return Number(fs.readFileSync(f, 'utf8')) || 0; } catch (e) { return -1; }
    };
    const wr = (f, v) => {
      fs.mkdirSync(STATE, { recursive: true });
      fs.writeFileSync(f, String(v));
    };
    const clean = (s) => String(s || '').replace(/[^\w-]/g, '');
    const input = JSON.parse(raw);
    const sid = clean(input.session_id);
    if (!sid) return;
    const cwd = winPath(input.cwd || process.cwd());
    if (!loadConfig(cwd).found) return;
    const sub = !!input.agent_id;
    const ev = input.hook_event_name;
    const d = bc.dir(cwd);
    const mainSeen = path.join(STATE, sid + '.seen');
    const baseF = path.join(STATE, sid + '.base');
    const seenF = sub ? path.join(STATE, sid + '-' + clean(input.agent_id) + '.seen') : mainSeen;
    const seqF = path.join(STATE, sid + '.seq');
    let seq = 0;
    if (!sub) { seq = Math.max(0, rd(seqF)) + 1; wr(seqF, seq); }
    if (ev === 'SessionStart') {
      const l = bc.list(d);
      wr(mainSeen, l.length ? l[l.length - 1].id : 0);
      wr(baseF, l.length ? l[l.length - 1].id : 0);
      return;
    }
    if (rd(seenF) < 0) wr(seenF, Math.max(0, rd(sub ? baseF : mainSeen)));
    const unseen = () => {
      const seen = rd(seenF);
      const l = bc.live(d).filter((b) => b.id > seen);
      if (!l.length) return null;
      wr(seenF, l[l.length - 1].id);
      const msgs = l.map((b) => bc.message(b, sub, cwd)).filter(Boolean);
      return msgs.length ? msgs.join('\n') : null;
    };
    if (ev === 'PostToolUse' || ev === 'UserPromptSubmit') {
      const m = unseen();
      if (!m) return;
      if (ev === 'UserPromptSubmit') process.stdout.write(m + '\n');
      else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: m } }));
      return;
    }
    if (ev !== 'Stop' || sub) return;
    const tick = () => {
      try {
        if (rd(seqF) !== seq) { clearInterval(timer); return; }
        const m = unseen();
        if (!m) return;
        clearInterval(timer);
        wr(seqF, seq + 1);
        process.stderr.write(m + '\n');
        process.exitCode = 2;
      } catch (e) { clearInterval(timer); }
    };
    const timer = setInterval(tick, POLL_MS);
    tick();
  } catch (e) {}
});
