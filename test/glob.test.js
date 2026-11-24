const test = require('node:test');
const assert = require('node:assert');
const { match } = require('../lib/glob');

test('**/*.md matches root and nested markdown', () => {
  assert.ok(match('**/*.md', 'README.md'));
  assert.ok(match('**/*.md', 'README.MD'));
  assert.ok(match('**/*.md', 'a/b.md'));
});

test('docs/** matches deep paths', () => {
  assert.ok(match('docs/**', 'docs/x/y'));
});

test('*.md does not match nested path', () => {
  assert.ok(match('*.md', 'a.md'));
  assert.ok(!match('*.md', 'a/b.md'));
});

test('? matches one non-slash character', () => {
  assert.ok(match('a?c', 'abc'));
  assert.ok(!match('a?c', 'a/c'));
});

test('literal dots are not wildcards', () => {
  assert.ok(match('.gitignore', '.gitignore'));
  assert.ok(!match('.gitignore', 'xgitignore'));
});
