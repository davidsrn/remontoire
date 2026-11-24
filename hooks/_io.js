const isAgy = process.argv.includes('--antigravity');

function readStdin(cb) {
  let raw = '';
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (raw += d));
  process.stdin.on('error', () => {});
  process.stdin.on('end', () => cb(raw));
}

function eventName(input) {
  return isAgy ? input.hookEventName : input.hook_event_name;
}

function sessionId(input) {
  return isAgy ? input.conversationId : input.session_id;
}

function cwdOf(input) {
  return input.cwd || (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) || process.cwd();
}

function commandOf(input) {
  if (isAgy) return (input.toolCall && input.toolCall.args && input.toolCall.args.CommandLine) || '';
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

module.exports = { isAgy, readStdin, eventName, sessionId, cwdOf, commandOf, agyNoop, agyInject };
