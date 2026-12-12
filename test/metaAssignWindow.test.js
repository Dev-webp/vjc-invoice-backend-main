const test = require('node:test');
const assert = require('node:assert');
const { isMetaLead, metaAssignmentOpen, canAutoAssign } = require('../src/utils/metaAssignWindow');

const ist = (hhmm) => new Date(`2026-12-12T${hhmm}:00+05:30`);

test('window opens exactly at 10:30 IST', () => {
  assert.equal(metaAssignmentOpen(ist('10:29')), false);
  assert.equal(metaAssignmentOpen(ist('10:30')), true);
  assert.equal(metaAssignmentOpen(ist('00:05')), false);
  assert.equal(metaAssignmentOpen(ist('18:00')), true);
});
test('only Facebook and Instagram leads are held', () => {
  assert.equal(isMetaLead({ source: 'Facebook' }), true);
  assert.equal(isMetaLead({ source: ' instagram ' }), true);
  assert.equal(isMetaLead({ source: 'Walk-in' }), false);
  assert.equal(canAutoAssign({ source: 'Facebook' }, ist('09:00')), false);
  assert.equal(canAutoAssign({ source: 'Facebook' }, ist('10:31')), true);
  assert.equal(canAutoAssign({ source: 'Walk-in' }, ist('09:00')), true);
});
test('start time can be changed and a bad value falls back to 10:30', () => {
  process.env.META_ASSIGN_START = '11:00';
  assert.equal(metaAssignmentOpen(ist('10:45')), false);
  process.env.META_ASSIGN_START = 'abc';
  assert.equal(metaAssignmentOpen(ist('10:29')), false);
  assert.equal(metaAssignmentOpen(ist('10:30')), true);
  delete process.env.META_ASSIGN_START;
});
