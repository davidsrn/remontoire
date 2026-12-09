const fs = require('fs');
const path = require('path');

let cache;

function load() {
  if (!cache) cache = JSON.parse(fs.readFileSync(path.join(__dirname, 'template-history.json'), 'utf8'));
  return cache;
}

function historyFor(relPath) {
  const h = load();
  return Object.prototype.hasOwnProperty.call(h, relPath) ? h[relPath] : [];
}

function templatePaths() {
  return Object.keys(load());
}

module.exports = { historyFor, templatePaths };
