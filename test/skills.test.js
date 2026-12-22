const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const dir = path.join(ROOT, 'skills');
const cliSrc = fs.readFileSync(path.join(ROOT, 'lib', 'cli.js'), 'utf8');
const known = new Set([...cliSrc.match(/const COMMANDS = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
const SIDE_EFFECT = ['handoff', 'land', 'broadcast', 'autopilot', 'effort', 'goal', 'coord', 'config', 'welcome', 'start', 'upgrade'];
const NO_ARGS = "If no arguments were passed, take them from the user's request.";

test('commands/ no longer exists', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'commands')));
});

for (const d of fs.readdirSync(dir).filter((n) => n !== 'workflow-init' && fs.statSync(path.join(dir, n)).isDirectory())) {
  const file = path.join(dir, d, 'SKILL.md');
  const policy = path.join(dir, d, 'agents', 'openai.yaml');
  test('skills/' + d + ' has name, description and only known rmt subcommands', () => {
    const text = fs.readFileSync(file, 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fm, 'frontmatter');
    assert.ok(new RegExp('^name:\\s*' + d + '\\s*$', 'm').test(fm[1]), 'name equals dir');
    assert.ok(/^description:\s*\S/m.test(fm[1]), 'description');
    assert.ok(!/^description:\s*[^"'\s].*(: | #)/m.test(fm[1]), 'an unquoted description with ": " or " #" is not valid YAML');
    for (const m of text.matchAll(/\brmt ([a-z]+)/g)) assert.ok(known.has(m[1]), 'unknown rmt subcommand: ' + m[1]);
    if (text.includes('$ARGUMENTS')) assert.ok(text.includes(NO_ARGS), 'ARGUMENTS needs the no-arguments sentence');
    assert.ok(!/AskUserQuestion|Agent tool/.test(text), 'no Claude tool names');
    assert.ok(text.includes('bin/rmt'), 'missing bin/rmt fallback');
  });
  test('skills/' + d + ' invocation guards', () => {
    const fm = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
    const guarded = SIDE_EFFECT.includes(d);
    assert.strictEqual(/^disable-model-invocation:\s*true\s*$/m.test(fm), guarded, 'disable-model-invocation');
    assert.strictEqual(/^description:.*Only when the user asks\.\s*$/m.test(fm), guarded, 'description suffix');
    assert.strictEqual(fs.existsSync(policy), guarded, 'agents/openai.yaml');
    if (guarded) assert.strictEqual(fs.readFileSync(policy, 'utf8').replace(/\r\n/g, '\n'), 'policy:\n  allow_implicit_invocation: false\n');
  });
}

test('skills/workflow-init has bin/rmt fallback', () => {
  const text = fs.readFileSync(path.join(dir, 'workflow-init', 'SKILL.md'), 'utf8');
  assert.ok(text.includes('bin/rmt'), 'missing bin/rmt fallback');
});
