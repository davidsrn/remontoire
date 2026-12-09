const { readStdin, cwdOf } = require('./_io');

readStdin(async (raw) => {
  try {
    if (require('./_io').disabled(raw)) return;
    const input = JSON.parse(raw);
    if (input.agent_id || !input.session_id || input.reason === 'clear' || input.reason === 'resume') return;
    const { winPath } = require('../lib/git');
    const coord = require('../lib/coord');
    const cwd = winPath(cwdOf(input));
    const env = { ...process.env, RMT_SESSION_ID: input.session_id };
    const who = coord.readPin(cwd, env);
    if (!who) return;
    await coord.run(['bye'], { cwd, env: { ...env, COORD_WHO: who }, quiet: true });
  } catch (e) {}
});
