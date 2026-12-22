const COMMANDS = ['usage', 'coord', 'autopilot', 'broadcast', 'land', 'init', 'doctor', 'statusline', 'budget', 'goal', 'config', 'guard-commit', 'start', 'status', 'handoff', 'plan', 'upgrade', 'report', 'agy'];

const USAGE = {
  usage: 'Usage: rmt usage [--json]',
  autopilot: 'Usage: rmt autopilot on|off|status|gate',
  broadcast: 'Usage: rmt broadcast byebye [minutes] | pause | resume | report | sync | say [--to <session>] <text> | status [id] [--wait [s]] | welcome | ack <id> "<note>" | halted',
  land: 'Usage: rmt land [--run] [--cleanup]',
  init: 'Usage: rmt init <answers.json> [--apply | --render <dir>]',
  doctor: 'Usage: rmt doctor [--agents-text]',
  statusline: "Usage: rmt statusline [-- '<cmd>']",
  budget: 'Usage: rmt budget [--json]',
  goal: 'Usage: rmt goal set <text> [--task <t>] [--check <c>] | status | done | clear',
  config: 'Usage: rmt config [show | get <key> | set <key> <value> | unset <key>]',
  'guard-commit': 'Usage: rmt guard-commit --msg-file <file>',
  start: 'Usage: rmt start <task-id> [--branch <name>] [--check <cmd> | --no-check]',
  status: 'Usage: rmt status [--json] [--catchup] | add "<text>" [--no-commit] | tidy [--dry-run] [--no-commit] | missed',
  handoff: 'Usage: rmt handoff "<text>" | --done "<summary>" [--takes-over <who>]... | --restore <name> [--who <name>] [--keep-coord] [--no-commit]',
  plan: 'Usage: rmt plan tick <id> [--note "<text>"] [--no-commit]',
  upgrade: 'Usage: rmt upgrade [--apply] [--test-command <cmd>]',
  report: 'Usage: rmt report [--since <12h | 2d | date>]',
  agy: 'Usage: rmt agy install',
};

function help() {
  console.log('Usage: rmt <command> [args]\n\nCommands:\n' + COMMANDS.map((c) => '  ' + c).join('\n') + '\n  help');
}

async function run(argv) {
  const name = argv[0];
  if (name === undefined || name === 'help') {
    help();
    return 0;
  }
  if (name === '--version' || name === '-v') {
    console.log(require('../package.json').version);
    return 0;
  }
  if (!COMMANDS.includes(name)) {
    console.error('rmt: unknown command: ' + name);
    help();
    return 3;
  }
  if (name !== 'coord') {
    const rest = argv.slice(1);
    const end = rest.indexOf('--');
    const flags = end === -1 ? rest : rest.slice(0, end);
    if (flags.includes('-h') || flags.includes('--help')) {
      console.log(USAGE[name]);
      return 0;
    }
  }
  return require('./' + name).main(argv.slice(1));
}

module.exports = { run };
