const fs = require('fs');
const path = require('path');

let raw = '';
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', () => {
  try {
    if (require('./_io').host !== 'claude') return;
    if (require('./_io').disabled(raw)) return;
    const input = JSON.parse(raw);
    const ev = input.hook_event_name;
    if (input.agent_id || (ev !== 'PreCompact' && !(ev === 'SessionStart' && input.source === 'compact'))) return;
    const ap = require('../lib/autopilot');
    const { loadConfig } = require('../lib/config');
    const { winPath, commonDir } = require('../lib/git');
    const cwd = winPath(input.cwd || process.cwd());
    const { config, found } = loadConfig(cwd);
    if (!found || !ap.isOn(input.session_id)) return;
    if (ev === 'PreCompact') {
      process.stdout.write('Summarise for an autopilot run that continues after compaction. Keep: the latest STATUS handoff line verbatim, the current PLAN step, every running worker (name, branch, worktree, task, when started), the session goal and its check, the user\'s standing instructions and open questions, and the last commit SHA. Drop: tool outputs, file contents and resolved discussion.\n');
      return;
    }
    const sid = input.session_id ? String(input.session_id).replace(/[^\w-]/g, '') : '';
    if (sid) {
      try { fs.unlinkSync(path.join(ap.DIR, sid + '.checkpoint')); } catch (e) {}
    }
    const out = ['Context was compacted during autopilot. Re-read the STATUS.md handoff, run rmt goal status and rmt coord status, check running workers, then continue the plan.'];
    try {
      const lines = fs.readFileSync(path.join(path.dirname(commonDir(cwd)), config.state.status), 'utf8').split(/\r?\n/);
      out.push('STATUS line 1: ' + lines[0]);
      const sf = require('../lib/statusfile');
      const first = sf.handoffItems(sf.parse(lines.join('\n')))[0];
      if (first) out.push('Latest handoff: ' + first.lines[0].replace(/^-\s+/, ''));
    } catch (e) {}
    process.stdout.write(out.join('\n') + '\n');
  } catch (e) {}
});
