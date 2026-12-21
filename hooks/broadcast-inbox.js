const io = require('./_io');
const { isAgy, readStdin, eventName, sessionId, cwdOf } = io;

readStdin((raw) => {
  let ev = '';
  const noop = () => {
    process.stdout.write(io.noop(ev, raw));
  };
  try {
    if (io.host !== 'claude' && !isAgy) return noop();
    if (io.disabled(raw)) return;
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const bc = require('../lib/broadcast');
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const { multiRepoOn } = require('../lib/shared');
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
    ev = eventName(input);
    const sid = clean(sessionId(input));
    if (!sid) return noop();
    const cwd = winPath(cwdOf(input));
    if (!loadConfig(cwd).found) return noop();
    const sub = !!input.agent_id;
    const d = bc.dir(cwd);
    const mainSeen = path.join(STATE, sid + '.seen');
    const baseF = path.join(STATE, sid + '.base');
    const seenF = sub ? path.join(STATE, sid + '-' + clean(input.agent_id) + '.seen') : mainSeen;
    const seqF = path.join(STATE, sid + '.seq');
    const sharedBaseF = path.join(STATE, sid + '.sharedBase');
    const initSharedBase = () => {
      const l = bc.list(bc.sharedBroadcastDir());
      wr(sharedBaseF, l.length ? l[l.length - 1].id : 0);
    };
    let seq = 0;
    if (!sub) { seq = Math.max(0, rd(seqF)) + 1; wr(seqF, seq); }
    if (ev === 'SessionStart') {
      const l = bc.list(d);
      wr(mainSeen, l.length ? l[l.length - 1].id : 0);
      wr(baseF, l.length ? l[l.length - 1].id : 0);
      if (multiRepoOn(cwd)) initSharedBase();
      if (!sub) require('../lib/notify').recordSessionState(cwd, sid, 'busy');
      return noop();
    }
    if (rd(seenF) < 0) wr(seenF, Math.max(0, rd(sub ? baseF : mainSeen)));
    const unseen = () => {
      const seen = rd(seenF);
      let sharedBase = 0;
      if (multiRepoOn(cwd)) {
        if (rd(sharedBaseF) < 0) initSharedBase();
        sharedBase = Math.max(0, rd(sharedBaseF));
      }
      const all = bc.liveAll(cwd).filter((b) => b.id > seen && !(b.global && b.id <= sharedBase));
      if (!all.length) return null;
      wr(seenF, all[all.length - 1].id);
      let name = null;
      const l = all.filter((b) => {
        if (b.cmd === 'say' && b.fromSid && b.fromSid === sid) return false;
        if (!b.to) return true;
        if (name === null) name = bc.who(cwd, { ...process.env, CLAUDE_CODE_SESSION_ID: sid });
        return b.to === name;
      });
      const msgs = l.map((b) => bc.message(b, sub, cwd)).filter(Boolean);
      return msgs.length ? msgs.join('\n') : null;
    };
    if (ev === 'PostToolUse' || ev === 'UserPromptSubmit' || (isAgy && ev === 'PreInvocation')) {
      if (!sub) require('../lib/notify').recordSessionState(cwd, sid, 'busy');
      try {
        require('../lib/coord').heartbeat(cwd, sid);
      } catch (e) {}
      const m = unseen();
      if (!m) return noop();
      if (isAgy) process.stdout.write(io.inject(m, ev));
      else if (ev === 'UserPromptSubmit') process.stdout.write(m + '\n');
      else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: m } }));
      return;
    }
    if (ev !== 'Stop' || sub) return noop();
    if (isAgy) {
      if (input.continuationActive) return noop();
      const m = unseen();
      process.stdout.write(m ? JSON.stringify({ decision: 'continue', reason: m }) : '{"decision":"allow"}');
      return;
    }
    if (io.headless) return noop();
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
  } catch (e) {
    noop();
  }
});
