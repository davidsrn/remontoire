const path = require('path');
const { HOSTS } = require('../lib/config');

function detectHost() {
  const flag = process.argv.find((a) => a.startsWith('--host='));
  const id = flag && flag.slice(7);
  if (id && HOSTS.includes(id)) return id;
  if (process.argv.includes('--antigravity')) return 'antigravity';
  if (process.env.COPILOT_CLI) return 'copilot';
  return 'claude';
}

const host = detectHost();
const isAgy = host === 'antigravity';

function readStdin(cb) {
  let raw = '';
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (raw += d));
  process.stdin.on('error', () => {});
  process.stdin.on('end', () => cb(raw));
}

function watchdog(deadlineSeconds, intervalMs = 30000) {
  const parent = process.ppid;
  const poll = setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch (e) {
      if (e.code !== 'EPERM') process.exit(0);
    }
  }, intervalMs);
  poll.unref();
  const limit = setTimeout(() => process.exit(0), deadlineSeconds * 1000);
  limit.unref();
}

function disabled(raw, ev) {
  try {
    const input = JSON.parse(raw);
    const name = path.basename(process.argv[1] || '', '.js');
    const { loadConfig } = require('../lib/config');
    const { winPath } = require('../lib/git');
    const list = String(process.env.RMT_DISABLED_HOOKS || '').split(',').map((x) => x.trim()).filter(Boolean).concat(loadConfig(winPath(cwdOf(input))).config.hooks.disabled);
    if (!list.includes(name)) return false;
    const e = ev || eventName(input);
    process.stdout.write(e === 'PreToolUse' ? allow(e) : noop(e, raw));
    return true;
  } catch (e) {
    return false;
  }
}

function eventName(input) {
  return isAgy ? input.hookEventName : input.hook_event_name;
}

function sessionId(input) {
  if (isAgy) return input.conversationId;
  if (host === 'cursor') return input.session_id || input.conversation_id;
  return input.session_id;
}

function cwdOf(input) {
  if (host === 'cursor') return input.cwd || (Array.isArray(input.workspace_roots) && input.workspace_roots[0]) || process.env.CURSOR_PROJECT_DIR || process.cwd();
  return input.cwd || (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) || process.cwd();
}

function commandOf(input) {
  if (isAgy) return (input.toolCall && input.toolCall.args && input.toolCall.args.CommandLine) || '';
  if (host === 'cursor') return input.command || (input.tool_input && input.tool_input.command) || '';
  return (input.tool_input && input.tool_input.command) || '';
}

function agyNoop(ev, raw) {
  if (ev === 'PreToolUse' || ev === 'Stop') return '{"decision":"allow"}';
  if (!ev && /"hookEventName"\s*:\s*"(PreToolUse|Stop)"/.test(raw || '')) return '{"decision":"allow"}';
  return '{}';
}

function agyInject(text) {
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
}

function noop(ev, raw) {
  if (isAgy) return agyNoop(ev, raw);
  if (host === 'cursor') return '{}';
  return '';
}

function inject(text, ev) {
  if (isAgy) return agyInject(text);
  if (host === 'cursor') return JSON.stringify({ additional_context: text });
  if (host === 'copilot') return JSON.stringify({ additionalContext: text });
  return text + '\n';
}

function deny(reason, ev) {
  if (isAgy) return JSON.stringify({ decision: 'deny', reason });
  if (host === 'cursor') return JSON.stringify({ permission: 'deny', user_message: reason, agent_message: reason });
  if (host === 'copilot') return JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason });
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  });
}

function allow(ev) {
  if (isAgy) return '{"decision":"allow"}';
  if (host === 'cursor') return JSON.stringify({ permission: 'allow' });
  return '';
}

module.exports = { host, isAgy, readStdin, watchdog, disabled, eventName, sessionId, cwdOf, commandOf, agyNoop, agyInject, noop, inject, deny, allow };
