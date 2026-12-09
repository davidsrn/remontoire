const fs = require('fs');
const path = require('path');
const { winPath } = require('../lib/git');
const { loadConfig, PROTECTED_CONFIGS } = require('../lib/config');
const { match } = require('../lib/glob');
const io = require('./_io');

const allow = () => {
  process.stdout.write(io.allow('PreToolUse'));
};

io.readStdin((raw) => {
  try {
    if (io.disabled(raw, 'PreToolUse')) return;
    const input = JSON.parse(raw);
    const ti = input.tool_input || {};
    const target = ti.file_path || ti.notebook_path;
    if (!target) return allow();
    const cwd = winPath(io.cwdOf(input));
    const { config, found, root } = loadConfig(cwd);
    const setting = config.guard.protectConfigs;
    if (!found || !setting) return allow();
    const abs = path.resolve(cwd, winPath(target));
    if (!fs.existsSync(abs)) return allow();
    const rel = path.relative(fs.realpathSync.native(winPath(root)), fs.realpathSync.native(abs)).split(path.sep).join('/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return allow();
    const globs = Array.isArray(setting) ? setting : PROTECTED_CONFIGS;
    if (!globs.some((g) => match(g, rel))) return allow();
    process.stdout.write(io.deny('Do not weaken the lint or format config to make a check pass: ' + rel + ' is protected (guard.protectConfigs). Fix the code instead. A person can change this file, or turn the guard off by setting guard.protectConfigs to false.', 'PreToolUse'));
  } catch (e) {
    allow();
  }
});
