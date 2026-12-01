const COMMANDS = ['usage', 'coord', 'autopilot', 'broadcast', 'land', 'init', 'doctor', 'statusline', 'budget', 'goal', 'config', 'guard-commit', 'start', 'status', 'handoff'];

function help() {
  console.log('Usage: rmt <command> [args]\n\nCommands:\n' + COMMANDS.map((c) => '  ' + c).join('\n') + '\n  help');
}

async function run(argv) {
  const name = argv[0];
  if (name === undefined || name === 'help') {
    help();
    return 0;
  }
  if (!COMMANDS.includes(name)) {
    console.error('rmt: unknown command: ' + name);
    help();
    return 3;
  }
  return require('./' + name).main(argv.slice(1));
}

module.exports = { run };
