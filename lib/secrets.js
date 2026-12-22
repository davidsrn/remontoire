const { match } = require('./glob');

const MARKER = 'rmt:allow-secret';

// Only keys with a fixed prefix or header: a generic "password =" rule would stop too many honest commits.
const KINDS = [
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['GitHub token', /\bgh[opsur]_[A-Za-z0-9]{36,}/],
  ['GitHub token', /\bgithub_pat_[A-Za-z0-9_]{60,}/],
  ['GitLab token', /\bglpat-[\w-]{20,}/],
  ['Anthropic key', /\bsk-ant-[a-z0-9]+-[\w-]{40,}/],
  ['OpenAI key', /\bsk-(?:proj|svcacct|admin)-[\w-]{40,}/],
  ['Google API key', /\bAIza[\w-]{35}/],
  ['Slack token', /\bxox[abeoprs]-[A-Za-z0-9-]{20,}/],
  ['Stripe live key', /\b[rs]k_live_[A-Za-z0-9]{20,}/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['SendGrid key', /\bSG\.[\w-]{22}\.[\w-]{43}/],
  ['private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/],
];
const PLACEHOLDER = /example|placeholder|redacted|x{6,}|0{8,}/i;

function secretsIn(lines, config) {
  const { secrets, secretsAllow } = config.guard;
  if (!secrets) return [];
  const found = [];
  for (const l of lines) {
    if (!l.added || l.text.includes(MARKER)) continue;
    for (const [kind, re] of KINDS) {
      const m = re.exec(l.text);
      if (!m || PLACEHOLDER.test(m[0]) || secretsAllow.some((g) => match(g, l.file))) continue;
      found.push({ kind, file: l.file, line: l.line, commit: l.commit });
      break;
    }
  }
  return found;
}

function where(s) {
  return s.file + ':' + s.line + ' ' + s.kind + (s.commit ? ' (commit ' + s.commit + ')' : '');
}

function listSecrets(found) {
  return found.slice(0, 10).map((s) => '  ' + where(s)).join('\n') + (found.length > 10 ? '\n  and ' + (found.length - 10) + ' more' : '');
}

module.exports = { MARKER, secretsIn, listSecrets };
