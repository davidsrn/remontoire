const fs = require('fs');
const path = require('path');
const coord = require('./coord');
const broadcast = require('./broadcast');
const { handoffItems, retire } = require('./statusfile');

const DAY_MS = 24 * 3600 * 1000;
const BRIEF_DAYS = 3;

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

function saveState(mainRoot, state) {
  try {
    writeState(mainRoot, state);
  } catch (e) {}
}

function supersede(model, { mainRoot, config, who, now = Date.now() }) {
  if (config.state.supersedeHandoffs === false) return { moved: [], archived: [] };
  const picked = pickStale(model, { who, isLive: (name) => isLive(mainRoot, name) });
  const state0 = readState(mainRoot);
  const asked = { ...(state0.asked || {}) };
  const restored = state0.restored && typeof state0.restored === 'object' ? state0.restored : {};
  const askKey = (i) => i.key + '|' + (i.date || '');
  picked.stale = picked.stale.filter((i) => !restored[askKey(i)]);
  picked.keptLive = picked.keptLive.filter((i) => !restored[askKey(i)]);
  const stale = picked.stale.filter((i) => !(asked[askKey(i)] && /^keep\b/i.test(broadcast.ackNote(mainRoot, asked[askKey(i)].id, i.key) || '')));
  let sent = false;
  for (const i of picked.keptLive) {
    if (asked[askKey(i)]) continue;
    try {
      const id = broadcast.sendTo(mainRoot, { to: i.key, cmd: 'ask', text: i.lines[0].replace(/^-\s+/, '').slice(0, 80), hours: 24 });
      asked[askKey(i)] = { id, at: new Date(now).toISOString() };
      sent = true;
    } catch (e) {}
  }
  if (!stale.length) {
    if (sent) saveState(mainRoot, { ...readState(mainRoot), asked });
    return { moved: [], archived: [] };
  }
  const set = new Set(stale);
  const moved = retire(model, (i) => set.has(i));
  const archived = stale.map((i) => i.key);
  const prev = readState(mainRoot);
  const fresh = prev.at && now - Date.parse(prev.at) < BRIEF_DAYS * DAY_MS && Array.isArray(prev.archived) ? prev.archived : [];
  const archivedList = [...fresh];
  for (const i of stale) {
    const date = i.date || '';
    if (!archivedList.some((a) => a.name === i.key && a.date === date)) archivedList.push({ name: i.key, date });
  }
  saveState(mainRoot, {
    ...prev,
    archived: archivedList,
    at: new Date(now).toISOString(),
    asked,
  });
  return { moved, archived };
}

function markRestored(mainRoot, item, now = Date.now()) {
  const prev = readState(mainRoot);
  const date = item.date || '';
  const archived = Array.isArray(prev.archived) ? prev.archived.filter((a) => !(a && a.name === item.key && a.date === date)) : [];
  saveState(mainRoot, { ...prev, archived, restored: { ...(prev.restored || {}), [item.key + '|' + date]: { at: new Date(now).toISOString() } } });
}

function briefLines(mainRoot, config, model, now = Date.now()) {
  if (config.state.supersedeHandoffs === false) return [];
  const out = [];
  const state = readState(mainRoot);
  const at = Date.parse(state.at);
  const names = Array.isArray(state.archived) ? [...new Set(state.archived.map((a) => a && a.name).filter(Boolean))] : [];
  if (names.length && at <= now && now - at < BRIEF_DAYS * DAY_MS) {
    out.push('Archived ' + names.length + ' old handoff' + (names.length === 1 ? '' : 's') + ' on ' + state.at.slice(0, 10) + ': ' + names.join(', ') + ' (bring one back with rmt handoff --restore <name>)');
  }
  const days = config.git && config.git.idleBranchDays;
  if (days > 0) {
    const asked = state.asked || {};
    const { keptLive } = pickStale(model, { who: null, isLive: (name) => isLive(mainRoot, name) });
    const old = keptLive.filter((i) => i.date && now - Date.parse(i.date) > days * DAY_MS);
    if (old.length) out.push('Handoffs older than ' + days + ' days from live sessions: ' + old.map((i) => i.key + (asked[i.key + '|' + i.date] ? ' (asked)' : '')).join(', '));
  }
  return out;
}

module.exports = { pickStale, readState, writeState, isLive, supersede, markRestored, briefLines };
