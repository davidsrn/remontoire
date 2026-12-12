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
    if (ev === 'UserPromptSubmit') {
      if (!/<task-notification>|Subagent hand-back/.test(input.prompt || '')) return;
    } else if (ev === 'PreToolUse') {
      if ((input.tool_input && input.tool_input.subagent_type) === 'web-fetch') return;
    } else return;
    const cwd = winPath(input.cwd || process.cwd());
    const { config, found, configPath } = loadConfig(cwd);
    if (ev === 'PreToolUse' && found) {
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
    const marker = sid ? path.join(ap.DIR, sid + '.usage-paused') : '';
    if (found && s.kind === 'ok' && marker) {
      try { fs.unlinkSync(marker); } catch (e) {}
    }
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
          else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: n.stop } }));
          return;
        }
        if (n.context) extra.push(n.context);
      } catch (e) {}
    }
    const cp = checkpoint();
    if (cp) extra.push(cp);
    if (!u) {
      if (ladder) {
        const text = [ladder, ...extra].join(' ');
        if (ev === 'UserPromptSubmit') process.stdout.write(text + '\n');
        else if (ladderDeny) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } }));
        else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text } }));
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
      else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: stop } }));
      return;
    }
    const pct = ap.pct(u.five_hour);
    let msg = 'Session usage ' + line('5h', u.five_hour) + '.';
    let limit = Infinity;
    if (found) {
      const c = config.usage.contextAt;
      const L = ap.limits(cwd);
      msg += ' Rules: >' + (c[1] ?? 80) + '% hand off only ~5 min tasks, >=' + (c[2] ?? 90) + '% launch nothing new, >=' + config.usage.wrapUpAt + '% wrap up (commit, STATUS handoff, continuation prompt).';
      if (!ap.isOn(input.session_id) && pct > (c[1] ?? 80) && pct < config.usage.wrapUpAt) msg += ' Past the hand-off threshold with work left: suggest a new session now (commit in-flight branches' + (config.git.mode === 'local' ? '' : ' and push') + ', write the STATUS handoff, give the user a self-contained continuation prompt) rather than waiting for the reset.';
      limit = config.usage.denyAgentAt;
      if (ap.isOn(input.session_id)) {
        limit = L.limit5h;
        msg += ' Autopilot is on (' + line('7d', u.seven_day) + ').';
        if (ap.pct(u.seven_day) >= L.limit7d) msg += ' Weekly usage >= ' + L.limit7d + '%: there will be no resume. Let running workers finish, commit, write the STATUS handoff, run `rmt autopilot off`, send the user a one-line push notification (PushNotification tool) that autopilot stopped at the weekly limit, and end.';
        else if (pct >= L.limit5h) msg += ' 5h >= ' + L.limit5h + '%: pause. Launch nothing new, let running workers finish, commit, write the STATUS handoff, send the user a one-line push notification (PushNotification tool) that you paused until ' + line('5h', u.five_hour).replace(/^.*resets /, '').replace(')', '') + ', and end the turn; a hook wakes you after the 5h reset to continue.';
      }
    }
    if (ladder) msg += ' ' + ladder;
    if (extra.length) msg += ' ' + extra.join(' ');
    if (ev === 'UserPromptSubmit') {
      process.stdout.write(msg + '\n');
    } else if (pct >= limit || ladderDeny) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: msg } }));
    } else {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg } }));
    }
  } catch (e) {}
});
