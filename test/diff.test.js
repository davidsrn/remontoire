const { test } = require('node:test');
const assert = require('node:assert');
const { parse } = require('../lib/diff');
const { testChanges } = require('../lib/testcheck');

test('content that looks like a file header stays content', () => {
  const out = ['--- a/x.sql', '+++ b/x.sql', '@@ -3 +3,2 @@', '--- old comment', '+++ plus', '+next', 'diff --git a/y b/y', '--- /dev/null', '+++ b/y', '@@ -0,0 +1 @@', '+y', ''].join('\n');
  assert.deepStrictEqual(parse(out).map((l) => [l.file, l.line, l.added, l.text]), [
    ['x.sql', 0, false, '-- old comment'],
    ['x.sql', 3, true, '++ plus'],
    ['x.sql', 4, true, 'next'],
    ['y', 1, true, 'y'],
  ]);
});

test('testChanges finds skip markers per language, in test files only', () => {
  const add = (file, text) => ({ file, line: 1, added: true, text });
  const skips = [
    ['test/a.test.js', "it.only('x', f)"],
    ['src/__tests__/a.ts', "xdescribe('x', f)"],
    ['tests/test_a.py', '@pytest.mark.skip(reason="x")'],
    ['pkg/a_test.go', '\tt.Skip("x")'],
    ['src/test/java/ATest.java', '  @Disabled'],
    ['tests/a.rs', '#[ignore]'],
  ];
  for (const [f, text] of skips) assert.strictEqual(testChanges([add(f, text)]).skips.length, 1, f);
  const fine = [
    ['src/list.js', 'list.skip(3)'],
    ['docs/specs/a.md', "it.skip('x', f)"],
    ['test/a.test.js', 'cursor.skip(3)'],
    ['test/a.test.js', "test('skip this', f)"],
  ];
  for (const [f, text] of fine) assert.deepStrictEqual(testChanges([add(f, text)]).skips, [], f + ' ' + text);
});

test('testChanges counts a moved or renamed test as kept', () => {
  const l = (added, text) => ({ file: 'test/a.test.js', line: 1, added, text });
  assert.strictEqual(testChanges([l(false, "test('a', f)"), l(true, "test('b', f)")]).fewer, 0);
  assert.strictEqual(testChanges([l(false, "test('a', f)"), l(false, "test('b', f)")]).fewer, 2);
});
