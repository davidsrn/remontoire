const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/|(?:^|\/)test_[^/]*\.py$|[._-](?:test|spec)\.\w+$|(?:Tests?|Spec)\.(?:java|kt|kts|swift|cs|scala|groovy|php)$/;

const SKIP = [
  /\b(?:it|test|describe|context|suite|t)\.(?:skip|only|todo)\s*\(/,
  /\b(?:xit|xtest|xdescribe|xcontext|fit|fdescribe)\s*\(/,
  /@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip)\w*|\bpytest\.skip\s*\(|\bself\.skipTest\s*\(/,
  /\bt\.Skip(?:Now|f)?\s*\(/,
  /@(?:Disabled|Ignore)\b|\bXCTSkip\w*\s*\(/,
  /#\[ignore\b/,
];

const DEFINES = /^\s*(?:await\s+)?(?:it|test|t\.test)(?:\.\w+)?\s*\(|^\s*(?:async\s+)?def\s+test_\w*|^\s*func\s+(?:\([^)]*\)\s*)?[Tt]est\w*\s*\(|^\s*@(?:Test|ParameterizedTest)\b|^\s*#\[(?:\w+::)?test\]/;

function testChanges(lines) {
  const skips = [];
  let removed = 0;
  let added = 0;
  for (const l of lines) {
    if (!TEST_FILE.test(l.file) || /\.(?:md|txt|json|ya?ml|snap)$/i.test(l.file)) continue;
    if (l.added && SKIP.some((re) => re.test(l.text))) skips.push(l.file + ':' + l.line);
    if (DEFINES.test(l.text)) l.added ? added++ : removed++;
  }
  return { skips, fewer: Math.max(0, removed - added) };
}

module.exports = { testChanges };
