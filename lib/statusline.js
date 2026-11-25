const fs = require('fs');
const { spawnSync } = require('child_process');
const budget = require('./budget');

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (e) {
    return '';
  }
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
  const cwd = (j.workspace && j.workspace.current_dir) || j.cwd || process.cwd();

  const i = argv.indexOf('--');
  if (i !== -1 && argv.length > i + 1) {
    const r = spawnSync(argv.slice(i + 1).join(' '), {
      shell: true,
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

  let limit = 0;
  try {
    limit = (await budget.state(cwd, sid, null)).limit;
  } catch (e) {
    /* print without a limit */
  }
  if (spend === null && sid) spend = budget.readCost(sid);
  console.log(own(spend, limit));
  return 0;
}

module.exports = { main };
