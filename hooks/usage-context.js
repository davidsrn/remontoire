const fs = require('fs');
const path = require('path');

function line(name, w) {
  if (!w || w.utilization == null) return name + ': n/a';
  const t = w.resets_at ? new Date(w.resets_at) : null;
  return name + ': ' + Math.round(w.utilization) + '%' + (t && !isNaN(t) ? ' (resets ' + t.toLocaleString('sv').slice(5, 16) + ')' : '');
}

let raw = '';
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('error', () => {});
process.stdin.on('end', async () => {
  try {
    if (require('./_io').host !== 'claude') return;
    if (require('./_io').disabled(raw)) return;
    const input = JSON.parse(raw);
    const ap = require('../lib/autopilot');
    const { loadConfig, forcedEffort, resolveModel } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const ev = input.hook_event_name;
    const canDeny = !(ev === 'PreToolUse' && input.tool_name === 'SendMessage');
    let ordinary = false;
    if (ev === 'UserPromptSubmit') {
      const sidp = input.session_id ? String(input.session_id).replace(/[^\w-]/g, '') : '';
      ordinary = !/<task-notification>|Subagent hand-back/.test(input.prompt || '') && !ap.isOn(input.session_id) && !(sidp && fs.existsSync(path.join(ap.DIR, sidp + '.pause')));
    } else if (ev === 'PreToolUse') {
      if ((input.tool_input && input.tool_input.subagent_type) === 'web-fetch') return;
      if (!canDeny && String((input.tool_input && input.tool_input.to) || '').startsWith('local_')) return;
    } else return;
    const cwd = winPath(input.cwd || process.cwd());
    const { config, found, configPath } = loadConfig(cwd);
    if (ev === 'PreToolUse' && found && canDeny) {
      const tier = forcedEffort(config);
      if (tier) {
        const expected = resolveModel(config, null, 'claude');
        if (!input.tool_input || input.tool_input.model !== expected) {
          process.stdout.write(JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: 'models.forceEffort is "' + tier + '" in ' + configPath + '; pass model: "' + expected + '" when launching Agent.',
            },
          }));
          return;
        }
      }
    }
    const { usageState, hhmm } = require('../lib/usage');
    const s = await usageState();
    const u = s.data;
    const sid = input.session_id ? String(input.session_id).replace(/[^\w-]/g, '') : '';
    const pre = (deny, text) => process.stdout.write(JSON.stringify({ hookSpecificOutput: deny && canDeny ? { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } : { hookEventName: 'PreToolUse', additionalContext: text } }));
    const usageMsg = (pct) => {
      let m = 'Session usage ' + line('5h', u.five_hour) + '.';
      if (found) {
        const c = config.usage.contextAt;
        m += ' Rules: >' + (c[1] ?? 80) + '% hand off only ~5 min tasks, >=' + (c[2] ?? 90) + '% launch nothing new, >=' + config.usage.wrapUpAt + '% wrap up (commit, STATUS handoff, continuation prompt).';
        if (!ap.isOn(input.session_id) && pct > (c[1] ?? 80) && pct < config.usage.wrapUpAt) m += ' Past the hand-off threshold with work left: suggest a new session now (commit in-flight branches' + (config.git.mode === 'local' ? '' : ' and push') + ', write the STATUS handoff, give the user a self-contained continuation prompt) rather than waiting for the reset.';
      }
      return m;
    };
    if (ordinary) {
      if (!sid || !u || !u.five_hour) return;
      const c = config.usage.contextAt;
      const ts = [c[1] ?? 80, c[2] ?? 90, config.usage.wrapUpAt];
      const file = path.join(ap.DIR, sid + '.usage-shown');
      let shown = [];
      try {
        const st = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Date.now() < new Date(st.resets_at).getTime()) shown = st.shown;
      } catch (e) {}
      const pct = ap.pct(u.five_hour);
      const crossed = ts.filter((t) => pct >= t);
      if (!crossed.some((t) => !shown.includes(t))) return;
      process.stdout.write(usageMsg(pct) + '\n');
      try {
        fs.mkdirSync(ap.DIR, { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ resets_at: u.five_hour.resets_at, shown: [...new Set([...shown, ...crossed])] }));
      } catch (e) {}
      return;
    }
    const marker = sid ? path.join(ap.DIR, sid + '.usage-paused') : '';
    if (found && s.kind === 'ok' && marker) {
      try { fs.unlinkSync(marker); } catch (e) {}
    }
    const pauseFile = sid ? path.join(ap.DIR, sid + '.pause') : '';
    const writePause = (kind, w) => {
      if (!pauseFile || !w || !w.resets_at) return;
      try {
        fs.mkdirSync(ap.DIR, { recursive: true });
        fs.writeFileSync(pauseFile, JSON.stringify({ kind, until: new Date(w.resets_at).toISOString(), at: new Date().toISOString(), pct: Math.round(ap.pct(w)) }));
      } catch (e) {}
    };
    const pauseNote = () => {
      if (!pauseFile) return '';
      let p;
      try { p = JSON.parse(fs.readFileSync(pauseFile, 'utf8')); } catch (e) { return ''; }
      const until = new Date(p.until).getTime();
      if (!(Date.now() >= until)) return '';
      const drop = () => { try { fs.unlinkSync(pauseFile); } catch (e) {} };
      if (!u || s.kind !== 'ok') {
        drop();
        return 'The ' + p.kind + ' pause expired at ' + hhmm(until) + ' and usage cannot be read now: run `rmt usage` before obeying it.';
      }
      if (p.kind === '5h') {
        const L = ap.limits(cwd);
        const now = Math.round(ap.pct(u.five_hour));
        if (now >= L.limit5h) return '5h reset passed but usage is still ' + now + '%: the pause stands until it drops below ' + L.limit5h + '%.';
        drop();
        return '5h reset passed (now ' + now + '%). Autopilot resumed: the earlier pause no longer applies; continue from the STATUS handoff.';
      }
      drop();
      return 'The ' + p.kind + ' pause expired at ' + hhmm(until) + ': run `rmt usage` before obeying it.';
    };
    let ladder = '';
    let ladderDeny = false;
    if (found && (s.kind === 'stale' || s.kind === 'limited')) {
      const now = Date.now();
      const F = s.failingSince ? now - s.failingSince : 0;
      ladder = 'Usage endpoint ' + (s.error === 'HTTP 429' ? 'rate-limited' : 'not answering (' + s.error + ')') + (s.blockedUntil > now ? ' until ' + hhmm(s.blockedUntil) : '') + ', last reading ' + (s.at ? Math.round((now - s.at) / 60000) + ' min old' : 'none') + ': ';
      if (F < 5 * 60000) {
        ladder += 'let dispatched subagents finish, launch only short (~5 min) tasks.';
      } else if (F >= 15 * 60000 && ap.isOn(input.session_id) && marker) {
        ladder += 'pause. Launch nothing new, let running workers finish, commit, write the STATUS handoff and end the turn; autopilot stays on and a hook wakes you when the endpoint answers again.';
        ladderDeny = true;
        try {
          fs.mkdirSync(ap.DIR, { recursive: true });
          fs.writeFileSync(marker, new Date().toISOString());
        } catch (e) {}
      } else {
        ladder += 'launch no new subagents until it answers; running subagents finish.';
        ladderDeny = true;
      }
    }
    const checkpoint = () => {
      if (!found || !sid || input.agent_id || !ap.isOn(input.session_id)) return '';
      const at = Number(config.autopilot.compactAt);
      if (!(at > 0)) return '';
      try {
        const c = JSON.parse(fs.readFileSync(path.join(ap.DIR, sid + '.context'), 'utf8'));
        const mark = path.join(ap.DIR, sid + '.checkpoint');
        if (!(Date.now() - c.at < 10 * 60000) || !(c.pct >= at) || fs.existsSync(mark)) return '';
        fs.writeFileSync(mark, new Date().toISOString());
        return 'Context ' + Math.round(c.pct) + '% full: at the next step boundary write the STATUS handoff (task, branch, workers running, next step), commit, then continue; compaction will keep the handoff.';
      } catch (e) {
        return '';
      }
    };
    // The budget runs before the no-usage path: under API billing there is never a usage reading.
    const extra = [];
    if (found && input.session_id) {
      try {
        const budget = require('../lib/budget');
        const n = budget.notice(await budget.state(cwd, input.session_id, u));
        if (n.stop) {
          if (ev === 'UserPromptSubmit') process.stdout.write(n.stop + '\n');
          else pre(true, n.stop);
          return;
        }
        if (n.context) extra.push(n.context);
      } catch (e) {}
    }
    const cp = checkpoint();
    if (cp) extra.push(cp);
    const pn = pauseNote();
    if (pn) extra.push(pn);
    if (!u) {
      if (ladder) {
        const text = [ladder, ...extra].join(' ');
        if (ev === 'UserPromptSubmit') process.stdout.write(text + '\n');
        else pre(ladderDeny, text);
        return;
      }
      if (!found || !ap.isOn(input.session_id) || s.kind === 'limited') {
        if (!extra.length) return;
        const text = extra.join(' ');
        if (ev === 'UserPromptSubmit') process.stdout.write(text + '\n');
        else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text } }));
        return;
      }
      const stop = 'Session usage unavailable (' + s.error + '), so autopilot cannot pace itself. Stop: launch nothing new, let running workers finish, commit, write the STATUS handoff, run `rmt autopilot off`, and end.';
      if (ev === 'UserPromptSubmit') process.stdout.write(stop + '\n');
      else pre(true, stop);
      return;
    }
    const pct = ap.pct(u.five_hour);
    let msg = usageMsg(pct);
    let limit = Infinity;
    if (found) {
      const L = ap.limits(cwd);
      limit = config.usage.denyAgentAt;
      if (ap.isOn(input.session_id)) {
        limit = L.limit5h;
        msg += ' Autopilot is on (' + line('7d', u.seven_day) + ').';
        if (ap.pct(u.seven_day) >= L.limit7d) {
          msg += ' Weekly usage >= ' + L.limit7d + '%: there will be no resume. Let running workers finish, commit, write the STATUS handoff, run `rmt autopilot off`, send the user a one-line push notification (PushNotification tool) that autopilot stopped at the weekly limit, and end.';
          writePause('7d', u.seven_day);
        } else if (pct >= L.limit5h) {
          msg += ' 5h >= ' + L.limit5h + '%: pause. Launch nothing new, let running workers finish, commit, write the STATUS handoff, send the user a one-line push notification (PushNotification tool) that you paused until ' + line('5h', u.five_hour).replace(/^.*resets /, '').replace(')', '') + ', and end the turn; a hook wakes you after the 5h reset to continue.';
          if (u.five_hour.resets_at) msg += ' You are paused until ' + hhmm(new Date(u.five_hour.resets_at).getTime()) + '; after that time this pause no longer applies: run `rmt usage` before obeying it.';
          writePause('5h', u.five_hour);
        }
      }
    }
    if (ladder) msg += ' ' + ladder;
    if (extra.length) msg += ' ' + extra.join(' ');
    if (ev === 'UserPromptSubmit') {
      process.stdout.write(msg + '\n');
    } else {
      pre(pct >= limit || ladderDeny, msg);
    }
  } catch (e) {}
});
