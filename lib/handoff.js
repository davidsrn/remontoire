const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const { topLevel, commonDir, branch, winPath } = require('./git');
const coord = require('./coord');
const shared = require('./shared');
const { parse, caps, handoffItems, addHandoff, addDated, retire, writeStatus } = require('./statusfile');
const { supersede, markRestored } = require('./supersede');

const USAGE = 'Usage: rmt handoff "<text>" | --done "<summary>" [--takes-over <who>]... | --restore <name> [--who <name>] [--keep-coord] [--no-commit]';

function parseArgs(argv) {
  let whoOpt;
  let done;
  let restore;
  let keepCoord = false;
  let noCommit = false;
  const takesOver = [];
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep-coord') {
      keepCoord = true;
    } else if (a === '--no-commit') {
      noCommit = true;
    } else if (a === '--who' || a.startsWith('--who=')) {
      const v = a === '--who' ? argv[++i] : a.slice(6);
      if (v === undefined || v === '') return { err: 'missing value for --who' };
      whoOpt = v;
    } else if (a === '--done' || a.startsWith('--done=')) {
      const v = a === '--done' ? argv[++i] : a.slice(7);
      if (v === undefined || v === '') return { err: 'missing value for --done' };
      done = v;
    } else if (a === '--restore' || a.startsWith('--restore=')) {
      const v = a === '--restore' ? argv[++i] : a.slice(10);
      if (v === undefined || v === '') return { err: 'missing value for --restore' };
      restore = v;
    } else if (a === '--takes-over' || a.startsWith('--takes-over=')) {
      const v = a === '--takes-over' ? argv[++i] : a.slice(13);
      if (v === undefined || v === '') return { err: 'missing value for --takes-over' };
      takesOver.push(v);
    } else if (a.startsWith('-')) {
      return { err: 'unknown flag: ' + a };
    } else {
      pos.push(a);
    }
  }
  if (restore !== undefined) {
    if (pos.length || done !== undefined || takesOver.length) return { err: '--restore cannot be combined with handoff text, --done or --takes-over' };
    return { restore, takesOver, whoOpt, keepCoord, noCommit };
  }
  if (done !== undefined) {
    if (pos.length) return { err: '--done cannot be combined with handoff text' };
    const summary = String(done).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (summary.length !== 1) return { err: '--done summary must be one line' };
    return { done: summary[0], takesOver, whoOpt, keepCoord, noCommit };
  }
  if (pos.length !== 1) return { err: pos.length ? 'unexpected argument: ' + pos[1] : 'missing handoff text' };
  const lines = String(pos[0]).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { err: 'handoff text is empty' };
  if (lines.length > 5) return { err: 'handoff exceeds 5 lines (got ' + lines.length + ')' };
  return { lines, takesOver, whoOpt, keepCoord, noCommit };
}

function restoreFromArchive(model, archivePath, name, config) {
  const key = name.replace(/[^A-Za-z0-9._-]/g, '-');
  if (!fs.existsSync(archivePath)) return null;
  const lines = fs.readFileSync(archivePath, 'utf8').split('\n');
  const blocks = [];
  let cur = null;
  lines.forEach((rawLine, idx) => {
    const line = rawLine.replace(/\r$/, '');
    const h = /^(?:-\s+)?HANDOFF(?=[\s:]|$)/.test(line) ? parse(line).items[0] : null;
    if (h && h.key === key) {
      const date = h.date || '';
      if (cur && cur.end === idx && cur.date === date) {
        cur.end = idx + 1;
      } else {
        cur = { start: idx, end: idx + 1, date };
        blocks.push(cur);
      }
    } else if (cur && cur.end === idx && /^\s+\S/.test(line)) {
      cur.end = idx + 1;
    }
  });
  if (!blocks.length) return null;
  let best = blocks[0];
  for (const b of blocks) if (b.date >= best.date) best = b;
  const taken = lines.slice(best.start, best.end).map((l) => l.replace(/\r$/, ''));
  const item = parse(taken.join('\n')).items[0];
  const replaced = retire(model, (i) => i.key === item.key);
  model.items.unshift(item);
  const maxHandoffs = caps(config).maxHandoffs;
  if (handoffItems(model).indexOf(item) >= maxHandoffs) {
    throw new Error('cannot restore ' + name + ': ' + config.state.status + ' is at its handoff cap (state.maxHandoffs = ' + maxHandoffs + '); close one with rmt handoff --done first');
  }
  const archiveText = [...lines.slice(0, best.start), ...lines.slice(best.end)].join('\n');
  return { key, item, replaced, archiveText };
}

function stripPrefix(line, who) {
  const ownRe = new RegExp('^HANDOFF\\s+' + escRe(who) + '(?:\\s+\\d{4}-\\d{2}-\\d{2})?(?:\\s*\\[[^\\]:]+\\])?:\\s*(.*)$');
  const m = ownRe.exec(line);
  if (m) return m[1].trim();
  const bare = /^HANDOFF\s+(.*)$/.exec(line);
  return bare ? bare[1].trim() : line;
}

function escRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main(argv) {
  const cwd = winPath(process.cwd());
  const loaded = loadConfig(cwd);
  if (!loaded.root) {
    console.error('rmt handoff: not inside a git repository');
    return 3;
  }
  const parsed = parseArgs(argv);
  if (parsed.err) {
    console.error('rmt handoff: ' + parsed.err);
    console.error(USAGE);
    return 2;
  }

  const { config } = loaded;
  const mainRoot = path.dirname(commonDir(cwd));
  const rawWho = parsed.whoOpt || coord.resolveWho(cwd, process.env);
  if (
    !parsed.whoOpt &&
    !process.env.COORD_WHO &&
    !coord.readPin(cwd, process.env) &&
    (!rawWho || ['main', 'master', 'HEAD'].includes(rawWho) || config.git.protected.includes(rawWho))
  ) {
    console.error('rmt handoff: on ' + (rawWho || 'detached HEAD') + ' without a session name; pass --who <name>, set COORD_WHO, or run rmt coord hello first');
    return 2;
  }
  const who = String(rawWho).replace(/[^A-Za-z0-9._-]/g, '-');

  let tag = '';
  try {
    const cur = branch(topLevel(cwd));
    if (cur && cur !== 'HEAD' && cur !== config.git.base && !(config.git.protected || []).includes(cur)) tag = cur;
  } catch (e) {}

  const date = new Date().toISOString().slice(0, 10);
  const notFound = [];
  let displaced = false;
  const mutate = (model, ctx) => {
    if (parsed.restore !== undefined) {
      const r = restoreFromArchive(model, path.join(ctx.targetRoot, config.state.archive), parsed.restore, config);
      if (!r) throw new Error('no archived handoff for ' + parsed.restore);
      displaced = r.replaced.length > 0;
      markRestored(mainRoot, r.item);
      return { moved: r.replaced, archiveText: r.archiveText };
    }
    const moved = [];
    for (const name of parsed.takesOver) {
      const key = name.replace(/[^A-Za-z0-9._-]/g, '-');
      const gone = retire(model, (i) => i.key === key || i.who === key);
      if (gone.length) moved.push(...gone);
      else notFound.push(name);
    }
    if (parsed.done !== undefined) {
      moved.push(...retire(model, (i) => i.key === who));
      addDated(model, date, parsed.done);
    } else {
      moved.push(...addHandoff(model, { who, date, tag, lines: parsed.lines.map((l) => stripPrefix(l, who)) }));
    }
    moved.push(...supersede(model, { mainRoot, config, who }).moved);
    return { moved };
  };

  const commitMessage =
    parsed.restore !== undefined
      ? 'docs(status): restore handoff ' + parsed.restore
      : 'docs(status): ' + (parsed.done !== undefined ? 'close handoff ' : 'handoff ') + who;
  let res;
  try {
    res = await writeStatus({ cwd, config, who, mutate, commitMessage, noCommit: parsed.noCommit });
  } catch (e) {
    if (parsed.restore !== undefined && /^(no archived handoff|cannot restore)/.test(e.message)) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
  if (res.skipped) {
    console.error('rmt handoff: timed out waiting for status-md lock');
    return 2;
  }

  if (!parsed.keepCoord && parsed.restore === undefined) {
    let cDir = null;
    try {
      cDir = coord.coordDir(mainRoot);
    } catch (e) {}
    if (cDir) {
      const coordEnv = { ...process.env, COORD_WHO: who };
      const localSession = fs.existsSync(path.join(cDir, 'sessions', who));
      const sharedSession =
        shared.multiRepoOn(mainRoot) &&
        shared.entries().some((e) => e.who === who && e.key === shared.repoInfo(mainRoot).key);
      if (localSession || sharedSession) {
        await coord.run(['bye'], { cwd: mainRoot, env: coordEnv, quiet: true });
      }
    }
  }

  for (const name of notFound) console.log('no handoff for ' + name);
  if (res.moved.length) console.log('moved ' + res.moved.length + ' line(s) to ' + config.state.archive);
  if (displaced) console.log('archived current handoff for ' + parsed.restore);
  if (parsed.restore !== undefined) console.log('restored handoff for ' + parsed.restore + ' - ' + res.note);
  else if (parsed.done !== undefined) console.log('handoff closed for ' + who + ' - ' + res.note);
  else console.log('handoff written for ' + who + ' (' + parsed.lines.length + ' line(s)) - ' + res.note);
  return 0;
}

module.exports = { main };
