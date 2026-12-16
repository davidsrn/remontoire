const fs = require('fs');
const path = require('path');
const coord = require('./coord');
const { handoffItems, retire } = require('./statusfile');

function pickStale(model, { who, isLive }) {
  const stale = [];
  const keptLive = [];
  for (const item of handoffItems(model)) {
    if (item.tag || item.key === who) continue;
    if (isLive(item.key)) keptLive.push(item);
    else stale.push(item);
  }
  return { stale, keptLive };
}

function stateFile(mainRoot) {
  return path.join(coord.coordDir(mainRoot), 'handoffs.json');
}

function readState(mainRoot) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(mainRoot), 'utf8'));
    if (s && typeof s === 'object' && !Array.isArray(s)) return s;
  } catch (e) {}
  return {};
}

function writeState(mainRoot, state) {
  const file = stateFile(mainRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

function isLive(mainRoot, name) {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return false;
  try {
    const age = (Date.now() - fs.statSync(path.join(coord.coordDir(mainRoot), 'sessions', name)).mtimeMs) / 1000;
    return coord.staleHrs(age, coord.staleSecs(mainRoot)) === null;
  } catch (e) {
    return false;
  }
}

function supersede(model, { mainRoot, config, who, now = Date.now() }) {
  if (config.state.supersedeHandoffs === false) return { moved: [], archived: [] };
  const { stale } = pickStale(model, { who, isLive: (name) => isLive(mainRoot, name) });
  if (!stale.length) return { moved: [], archived: [] };
  const set = new Set(stale);
  const moved = retire(model, (i) => set.has(i));
  const archived = stale.map((i) => i.key);
  writeState(mainRoot, {
    ...readState(mainRoot),
    archived: stale.map((i) => ({ name: i.key, date: i.date || '' })),
    at: new Date(now).toISOString(),
  });
  return { moved, archived };
}

module.exports = { pickStale, readState, writeState, isLive, supersede };
