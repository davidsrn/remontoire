const { isAgy, readStdin, eventName, sessionId, cwdOf, agyInject } = require('./_io');

const noop = () => {
  if (isAgy) process.stdout.write('{}');
};

readStdin((raw) => {
  try {
    const input = JSON.parse(raw);
    if (input.agent_id) return noop();
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    if (!loadConfig(winPath(cwdOf(input))).found) return noop();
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
    } else if (eventName(input) === 'SessionStart') {
      line = 'No session goal set. Set one with rmt goal set "<text>" [--task ...] [--check ...] once the task is picked.';
    } else {
      return noop();
    }
    process.stdout.write(isAgy ? agyInject(line) : line + '\n');
  } catch (e) {
    noop();
  }
});
