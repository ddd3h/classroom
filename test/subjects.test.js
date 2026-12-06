const test = require('node:test');
const assert = require('node:assert/strict');
const { toTags, fromTags, normalizeSubject, TAGS } = require('../public/subjects');

test('tag order is 英数国理社他', () => {
  assert.deepEqual(TAGS, ['英', '数', '国', '理', '社', '他']);
});

test('toTags parses full names, abbreviations, any order', () => {
  assert.deepEqual(toTags('数学'), ['数']);
  assert.deepEqual(toTags('その他'), ['他']);
  assert.deepEqual(toTags('理数英社'), ['英', '数', '理', '社']);
  assert.deepEqual(toTags('英数理社'), ['英', '数', '理', '社']);
  assert.deepEqual(toTags('-'), []);
  assert.deepEqual(toTags(''), []);
  assert.equal(toTags('古文'), null);
});

test('fromTags: none → "-", one → full name, many → ordered abbreviations', () => {
  assert.equal(fromTags([]), '-');
  assert.equal(fromTags(['数']), '数学');
  assert.equal(fromTags(['他']), 'その他');
  assert.equal(fromTags(['社', '英', '国']), '英国社');
  assert.equal(fromTags(['他', '数', '英']), '英数他');
});

test('normalizeSubject canonicalizes or returns null', () => {
  assert.equal(normalizeSubject('理数英社'), '英数理社');
  assert.equal(normalizeSubject('国語'), '国語');
  assert.equal(normalizeSubject(''), '-');
  assert.equal(normalizeSubject('古文'), null);
});
