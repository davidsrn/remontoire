const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const dir = path.join(ROOT, 'commands');
const cliSrc = fs.readFileSync(path.join(ROOT, 'lib', 'cli.js'), 'utf8');
const known = new Set([...cliSrc.match(/const COMMANDS = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));

for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md'))) {
  test('commands/' + f + ' has a description and only known rmt subcommands', () => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fm, 'frontmatter');
    assert.ok(/^description:\s*\S/m.test(fm[1]), 'description');
    for (const m of text.matchAll(/\brmt ([a-z]+)/g)) assert.ok(known.has(m[1]), 'unknown rmt subcommand: ' + m[1]);
  });
}
