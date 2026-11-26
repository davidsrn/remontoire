const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const budget = require('./budget');
const usage = require('./usage');

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (e) {
    return '';
  }
}

function bashShell() {
  if (process.platform !== 'win32') return true;
  const candidates = [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || true;
}

function own(spend, limit) {
  const s = '$' + (Number(spend) || 0).toFixed(2);
  return limit > 0 ? 'rmt ' + s + '/$' + limit.toFixed(2) + ' est.' : 'rmt ' + s + ' est.';
}

async function main(argv) {
  const raw = readStdin();
  let j;
  try {
    j = JSON.parse(raw);
  } catch (e) {
    return 0;
  }
  if (!j || typeof j !== 'object') return 0;
  const sid = j.session_id;
  const cost = j.cost && j.cost.total_cost_usd;
  let spend = typeof cost === 'number' && Number.isFinite(cost) ? cost : null;
  if (sid && spend !== null) {
    try {
      budget.writeCost(sid, spend);
    } catch (e) {
      /* never fail the status line */
    }
  }
  if (j.rate_limits) {
    try {
      usage.recordReading(j.rate_limits);
    } catch (e) {
      /* never fail the status line */
    }
  }
  const used = j.context_window && j.context_window.used_percentage;
  if (sid && typeof used === 'number' && Number.isFinite(used)) {
    try {
      const { DIR } = require('./autopilot');
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(path.join(DIR, String(sid).replace(/[^\w-]/g, '') + '.context'), JSON.stringify({ pct: used, at: Date.now() }));
    } catch (e) {
      /* never fail the status line */
    }
  }
  const cwd = (j.workspace && j.workspace.current_dir) || j.cwd || process.cwd();

  const i = argv.indexOf('--');
  if (i !== -1 && argv.length > i + 1) {
    // One argument (what rmt init writes): the whole command, run verbatim so its own
    // quoting, pipes and && survive. Several arguments: joined, for older setups.
    const rest = argv.slice(i + 1);
    const r = spawnSync(rest.length === 1 ? rest[0] : rest.join(' '), {
      shell: bashShell(),
      input: raw,
      encoding: 'utf8',
      timeout: 5000,
      cwd,
    });
    if (!r.error && r.status === 0) {
      process.stdout.write(r.stdout || '');
      return 0;
    }
  }

  // The limit is shown only in usd mode: a pct limit is 5h-window points, not dollars.
  let limit = 0;
  try {
    const st = await budget.state(cwd, sid, null);
    if (st.mode === 'usd') limit = st.limit;
  } catch (e) {
    /* print without a limit */
  }
  if (spend === null && sid) spend = budget.readCost(sid);
  console.log(own(spend, limit));
  return 0;
}

module.exports = { main };
