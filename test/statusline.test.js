const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpRepo, tmpRoot } = require('./helpers');

const BIN = path.resolve(__dirname, '..', 'bin', 'rmt');

function run(input, args = [], opts = {}) {
  const repo = tmpRepo();
  fs.writeFileSync(path.join(repo, '.remontoire.json'), JSON.stringify({ version: 1, ...(opts.cfg || {}) }));
  const home = tmpRoot();
  const ap = path.join(tmpRoot(), 'ap');
  const r = spawnSync('node', [BIN, 'statusline', ...args], {
    cwd: repo,
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: {
      ...process.env,
      ANTHROPIC_API_KEY: opts.pct ? '' : 'x',
      ANTHROPIC_AUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '',
      CLAUDE_CODE_USE_VERTEX: '',
      CLAUDE_CODE_USE_FOUNDRY: '',
      CLAUDE_CONFIG_DIR: '',
      HOME: home,
      USERPROFILE: home,
      AUTOPILOT_DIR: ap,
      ...(opts.env || {}),
    },
  });
  return { stdout: r.stdout, code: r.status, ap };
}

const J = { session_id: 's1', cost: { total_cost_usd: 1.234 } };

test('records cost and prints the estimate line', () => {
  const r = run(J);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(fs.readFileSync(path.join(r.ap, 's1.cost'), 'utf8'), '1.234');
  assert.ok(r.stdout.startsWith('rmt $1.23/$5.00'), r.stdout);
  assert.ok(r.stdout.includes('est.'));
});

test('wrapped command output passes through and cost is still written', () => {
  const r = run(J, ['--', 'node', '-e', '"process.stdin.pipe(process.stdout)"']);
  assert.strictEqual(r.code, 0);
  assert.deepStrictEqual(JSON.parse(r.stdout), J);
  assert.ok(fs.existsSync(path.join(r.ap, 's1.cost')));
});

test('failing wrapped command falls back to the rmt line', () => {
  const r = run(J, ['--', 'node', '-e', '"process.exit(3)"']);
  assert.strictEqual(r.code, 0);
  assert.ok(r.stdout.startsWith('rmt $1.23/$5.00'), r.stdout);
});

test('bad JSON prints nothing and exits 0', () => {
  const r = run('not json');
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, '');
});

test('missing cost writes no cost file', () => {
  const r = run({ session_id: 's1' });
  assert.strictEqual(r.code, 0);
  assert.ok(!fs.existsSync(path.join(r.ap, 's1.cost')));
});

test('one wrapped argument runs verbatim through the shell (pipes survive)', () => {
  const cmd = 'node -e "process.stdout.write(String(1+1))" | node -e "process.stdin.pipe(process.stdout)"';
  const r = run(J, ['--', cmd]);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, '2');
});

const WIN_BASH =
  process.platform === 'win32' &&
  [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ].some((p) => p && fs.existsSync(p));

test('wrapped command runs under bash on Windows', { skip: !WIN_BASH }, () => {
  const r = run(J, ['--', 'echo $((1+2))']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout.trim(), '3');
});

test('pct mode prints the spend estimate without the pct limit as dollars', () => {
  const r = run(J, [], { pct: true, cfg: { usage: { sessionPct: 10 } } });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout.trim(), 'rmt $1.23 est.');
});

test('rate_limits fill the usage cache and the output is unchanged', () => {
  const cache = path.join(tmpRoot(), 'cache.json');
  const rl = { five_hour: { used_percentage: 23.5, resets_at: 1738425600 }, seven_day: { used_percentage: 41.2, resets_at: 1738857600 } };
  const r = run({ ...J, rate_limits: rl }, [], { env: { RMT_USAGE_CACHE: cache } });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, run(J).stdout);
  const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.strictEqual(c.data.five_hour.utilization, 23.5);
  assert.strictEqual(c.data.seven_day.utilization, 41.2);
});

test('context_window.used_percentage is recorded and the output is unchanged', () => {
  const r = run({ ...J, context_window: { used_percentage: 64.2 } });
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.stdout, run(J).stdout);
  const c = JSON.parse(fs.readFileSync(path.join(r.ap, 's1.context'), 'utf8'));
  assert.strictEqual(c.pct, 64.2);
  assert.ok(Math.abs(Date.now() - c.at) < 60000);
});

test('a null used_percentage writes no context file', () => {
  const r = run({ ...J, context_window: { used_percentage: null } });
  assert.ok(!fs.existsSync(path.join(r.ap, 's1.context')));
});

test('shows when the 5h window fills at the current pace', () => {
  const root = tmpRoot();
  const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
  const row = { at: new Date(Date.now() - 20 * 60000).toISOString(), five_hour: { utilization: 40, resets_at: new Date(reset * 1000).toISOString() } };
  fs.writeFileSync(path.join(root, 'rmt-usage-history.jsonl'), JSON.stringify(row) + '\n');
  const env = { RMT_USAGE_CACHE: path.join(root, 'cache.json') };
  const r = run({ ...J, rate_limits: { five_hour: { used_percentage: 60, resets_at: reset } } }, [], { env });
  assert.match(r.stdout, / \| 5h full ~\d\d:\d\d\n$/);
  const slow = run({ ...J, rate_limits: { five_hour: { used_percentage: 40, resets_at: reset } } }, [], { env });
  assert.doesNotMatch(slow.stdout, /5h full/);
});
