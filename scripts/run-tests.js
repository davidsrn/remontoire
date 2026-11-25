const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const testDir = path.join(__dirname, '..', 'test');
const files = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(testDir).filter((f) => f.endsWith('.test.js')).map((f) => path.join(testDir, f));
const args = ['--test', ...files];
const child = spawn(process.execPath, args, { stdio: ['inherit', 'pipe', 'pipe'] });
const chunks = [];

child.stdout.on('data', (d) => {
  process.stdout.write(d);
  chunks.push(d);
});
child.stderr.on('data', (d) => {
  process.stderr.write(d);
  chunks.push(d);
});
child.on('error', (e) => {
  console.error(e && e.message ? e.message : String(e));
  process.exit(1);
});
child.on('close', (code) => {
  const out = Buffer.concat(chunks).toString('utf8');
  const warned = /\(node:\d+\).*Warning:|^Warning:/m.test(out);
  if (warned) console.error('Test runner failed: Node warning detected in output.');
  process.exit(code === 0 && !warned ? 0 : (code || 1));
});
