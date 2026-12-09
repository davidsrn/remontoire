const io = require('./_io');
const { isAgy, readStdin, cwdOf } = io;
const { winPath } = require('../lib/git');
const { loadConfig, forcedEffort, resolveModel } = require('../lib/config');

const allow = () => {
  process.stdout.write(io.allow('PreToolUse'));
};

readStdin((raw) => {
  try {
    if (!isAgy) return;
    if (io.disabled(raw)) return;
    const input = JSON.parse(raw);
    const cwd = winPath(cwdOf(input));
    const { config, found } = loadConfig(cwd);
    if (!found || !forcedEffort(config)) return allow();
    const model = resolveModel(config, null, 'antigravity');
    process.stdout.write(JSON.stringify({ decision: 'allow', overwrite: { Model: model } }));
  } catch (e) {
    allow();
  }
});
