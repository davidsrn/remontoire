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
    let line;
    if (g && g.doneAt) {
      line = 'Session goal done: ' + g.text + '. Wrap up: commit, STATUS line and handoff, suggest the next session, and end.';
    } else if (g) {
      line = 'Session goal: ' + g.text + (g.task ? ' (task: ' + g.task + ')' : '') + (g.check ? ' (check: ' + g.check + ')' : '') +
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
