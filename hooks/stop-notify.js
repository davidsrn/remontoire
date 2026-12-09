const io = require('./_io');
const { isAgy, readStdin } = io;

readStdin(async (raw) => {
  try {
    if (io.host !== 'claude' && !isAgy) return process.stdout.write(io.noop('Stop', raw));
    if (io.disabled(raw)) return;
    const input = JSON.parse(raw);
    await require('../lib/notify').evaluateStop(input, { isAgy });
  } catch (e) {}
  process.stdout.write(io.noop('Stop', raw));
});
