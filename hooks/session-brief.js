const io = require('./_io');
const { isAgy, readStdin, cwdOf } = io;

function cut(s, n) { return s.length > n ? s.slice(0, n - 3) + '...' : s; }

// The usage read is capped so a slow endpoint never costs the brief (SessionStart has 15 s).
const USAGE_WAIT_MS = 3000;
const MERGED_WAIT_MS = 4000;
let timedOut = false;

function skippedLine(reason) { return 'Merged-worktree check skipped (' + reason + '); run rmt land --cleanup to check again'; }
function missedSkippedLine(reason) { return 'Missed-work check skipped (' + reason + '); run rmt status missed to check'; }

function within(p, ms) {
  let t;
  const late = new Promise((res) => {
    t = setTimeout(() => {
      timedOut = true;
      res(null);
    }, ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

// A timed-out usage request still holds the event loop: exit once stdout is flushed.
function write(text) {
  if (timedOut) process.stdout.write(text, () => process.exit(0));
  else process.stdout.write(text);
}

const noop = () => {
  const out = io.noop('SessionStart');
  if (out) write(out);
  else if (timedOut) process.exit(0);
};

readStdin(async (raw) => {
  try {
    if (io.disabled(raw)) return;
    const fs = require('fs');
    const path = require('path');
    const { loadConfig, forcedEffort, tierModels, resolveModel, hasModelTable } = require('../lib/config');
    const { winPath, commonDir } = require('../lib/git');
    const input = JSON.parse(raw);
    if (input.agent_id) return noop();
    const cwd = winPath(cwdOf(input));
    const loaded = loadConfig(cwd);
    if (!loaded.found) return noop();
    const { config } = loaded;
    if (!isAgy && input.session_id && config.usage.sessionPct > 0) {
      // Baseline for the pct budget at the session's start (best effort, before any early return).
      try {
        const u = await within(require('../lib/usage').readUsage(), USAGE_WAIT_MS);
        if (u && u.five_hour) require('../lib/budget').observe(input.session_id, u.five_hour);
      } catch (e) {}
    }
    const root = path.dirname(commonDir(cwd));
    const out = ['Session brief (SessionStart hook, from the main checkout; still read what AGENTS.md "Every run" asks for the task you pick):'];
    const sf = require('../lib/statusfile');
    let lines;
    let model;
    try {
      lines = fs.readFileSync(path.join(root, config.state.status), 'utf8').split(/\r?\n/);
      model = sf.parse(lines.join('\n'));
    } catch (e) {
      return noop();
    }
    out.push('STATUS line 1: ' + lines[0]);
    const hostKey = isAgy ? 'antigravity' : 'claude';
    if (hasModelTable(io.host)) {
      const m = tierModels(config, hostKey);
      out.push('Models: low=' + m.low + ', medium=' + m.medium + ', high=' + m.high);
    }
    const forced = hasModelTable(io.host) && forcedEffort(config);
    if (forced) out.push('OVERRIDE active: forceEffort=' + forced + ' (all delegated tasks use ' + resolveModel(config, null, hostKey) + ')');
    const h = sf.handoffItems(model).slice(0, sf.caps(config).maxHandoffs).map((i) => i.lines[0].replace(/^-\s+/, ''));
    if (h.length) out.push('Latest handoffs:', ...h.map((l) => '- ' + cut(l, 220)));
    try {
      out.push(...require('../lib/supersede').briefLines(root, config, model));
    } catch (e) {}
    const tidy = sf.findings(model, sf.caps(config));
    if (tidy.length) out.push('STATUS.md needs tidying (' + tidy.join('; ') + '): run rmt status tidy');
    try {
      const pruned = require('../lib/coord').prune(cwd);
      if (pruned.length) out.push(cut('Pruned from coord board (stale for coord.staleHours): ' + pruned.join(', '), 300));
    } catch (e) {}
    try {
      const st = require('../lib/coord').status(cwd).filter(Boolean);
      if (st.length) out.push('Coord board (sessions and locks):', ...st.slice(0, 12).map((l) => '- ' + cut(l, 160)));
    } catch (e) {}
    {
      const { shared, local } = config.coord.locks;
      const sh = require('../lib/shared').multiRepoOn(cwd) ? 'shared ' + shared.join(', ') + ' (cross repos)' : 'devices ' + shared.join(', ');
      out.push(cut('Lock names: ' + sh + (local.length ? ', local ' + local.join(', ') : '') + '; task-<M> per task. Claim a device before installing to it.', 300));
    }
    try {
      const bc = require('../lib/broadcast');
      const l = bc.list(bc.dir(cwd));
      const b = l[l.length - 1];
      if (b && Date.now() < b.expires) out.push('Last broadcast: ' + b.cmd + ' ' + Math.round((Date.now() - b.id) / 60000) + ' min ago (sent before this session started; it is not addressed to you).');
    } catch (e) {}
    let missed = null;
    const t0 = Date.now();
    try {
      missed = require('../lib/missed');
      missed = { briefLine: missed.briefLine, prep: missed.prepare(root, config) };
    } catch (e) {
      missed = null;
    }
    const missedLine = (prs) => {
      try {
        if (missed) {
          const l = missed.briefLine(missed.prep, prs);
          if (l) out.push(l);
        }
      } catch (e) {}
    };
    if (config.git.mode === 'pr' || config.git.mode === 'gitflow') {
      try {
        const land = require('../lib/land');
        if (typeof land.mergedWorktrees === 'function') {
          const wantPrs = !!(missed && (missed.prep.plan || missed.prep.idle.length));
          const m = await land.mergedWorktrees(root, Math.max(MERGED_WAIT_MS - (Date.now() - t0), 1), wantPrs, MERGED_WAIT_MS);
          if (m.branches.length) out.push('Merged PRs with worktrees: ' + m.branches.join(', ') + '; run rmt land --cleanup');
          if (m.skipped) {
            const late = /timed out/.test(m.skipped);
            if (late) timedOut = true;
            if (m.checked) out.push(skippedLine(m.skipped));
            else if (late) out.push(missedSkippedLine(m.skipped));
          }
          missedLine(m.prs);
        }
      } catch (e) {
        out.push(skippedLine('check failed: ' + cut(String((e && e.message) || e).split('\n')[0], 80)));
      }
    } else {
      missedLine(null);
    }
    if (out.length > 1) {
      const text = out.join('\n');
      write(io.inject(text, 'SessionStart'));
    } else {
      noop();
    }
  } catch (e) {
    noop();
  }
});
