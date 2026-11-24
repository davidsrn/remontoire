const { isAgy, readStdin, cwdOf } = require('./_io');
const { winPath } = require('../lib/git');
const { loadConfig, forcedEffort, resolveModel } = require('../lib/config');

const allow = () => {
  if (isAgy) process.stdout.write('{"decision":"allow"}');
};

readStdin((raw) => {
  try {
    if (!isAgy) return;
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
