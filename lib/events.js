const fs = require('fs');
const path = require('path');
const ap = require('./autopilot');
const shared = require('./shared');

const EXT = '.events.jsonl';

// The same repo can be reached through a symlink or a Windows short path.
function real(dir) {
  try {
    return fs.realpathSync.native(dir);
  } catch (e) {
    return dir;
  }
}

function read(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch (e) {
          return [];
        }
      });
  } catch (e) {
    return [];
  }
}

function log(cwd, sid, ev, data = {}) {
  try {
    const clean = String(sid || '').replace(/[^\w-]/g, '');
    if (!clean) return;
    fs.mkdirSync(ap.DIR, { recursive: true });
    fs.appendFileSync(path.join(ap.DIR, clean + EXT), JSON.stringify({ at: new Date().toISOString(), sid: clean, repo: real(shared.mainRoot(cwd)), ev, ...data }) + '\n');
  } catch (e) {}
}

function last(sid, ev) {
  return read(ap.flagPath(sid) + EXT)
    .filter((e) => e.ev === ev)
    .pop();
}

function since(root, ms) {
  const repo = real(root);
  let names = [];
  try {
    names = fs.readdirSync(ap.DIR).filter((n) => n.endsWith(EXT));
  } catch (e) {}
  return names
    .flatMap((n) => read(path.join(ap.DIR, n)))
    .filter((e) => e.repo === repo && Date.parse(e.at) >= ms)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

module.exports = { log, last, since };
