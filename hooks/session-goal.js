const io = require('./_io');
const { readStdin, eventName, sessionId, cwdOf } = io;

const noop = () => {
  process.stdout.write(io.noop('SessionStart'));
};

readStdin((raw) => {
  try {
    if (io.disabled(raw)) return;
    const input = JSON.parse(raw);
    if (input.agent_id) return noop();
    const ev = eventName(input);
    if (io.isAgy && ev === 'PreInvocation' && typeof input.invocationNum === 'number' && input.invocationNum > 0) return noop();
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const cwd = winPath(cwdOf(input));
    if (!loadConfig(cwd).found) return noop();
    require('../lib/notify').recordSessionState(cwd, sessionId(input), 'busy');
    const g = require('../lib/goal').readGoal(sessionId(input));
    // One line per field: collapse whitespace and cut each field to 200 chars.
    const one = (s) => {
      const t = String(s).replace(/\s+/g, ' ').trim();
      return t.length > 200 ? t.slice(0, 197) + '...' : t;
    };
    let line;
    if (g && g.doneAt) {
      line = 'Session goal done: ' + one(g.text) + '. Wrap up: commit, STATUS line and handoff, suggest the next session, and end.';
    } else if (g) {
      line = 'Session goal: ' + one(g.text) + (g.task ? ' (task: ' + one(g.task) + ')' : '') + (g.check ? ' (check: ' + one(g.check) + ')' : '') +
        '. Stay on it; for unrelated requests, suggest a new session.';
    } else if (/^sessionstart$/i.test(ev)) {
      line = 'No session goal set. Set one with rmt goal set "<text>" [--task ...] [--check ...] once the task is picked.';
    } else {
      return noop();
    }
    process.stdout.write(io.inject(line, ev));
  } catch (e) {
    noop();
  }
});
