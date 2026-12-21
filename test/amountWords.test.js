const test = require('node:test');
const assert = require('node:assert');
const { rupeesInWords, amountLine } = require('../src/utils/amountWords');

test('matches the wording used on the agreements', () => {
  assert.equal(rupeesInWords(41300), 'Forty-One Thousand and Three Hundred');
  assert.equal(rupeesInWords(30000), 'Thirty Thousand');
  assert.equal(rupeesInWords(11300), 'Eleven Thousand and Three Hundred');
  assert.equal(rupeesInWords(75000), 'Seventy-Five Thousand');
});
test('small and round numbers', () => {
  assert.equal(rupeesInWords(0), 'Zero');
  assert.equal(rupeesInWords(7), 'Seven');
  assert.equal(rupeesInWords(19), 'Nineteen');
  assert.equal(rupeesInWords(100), 'One Hundred');
  assert.equal(rupeesInWords(101), 'One Hundred and One');
  assert.equal(rupeesInWords(1000), 'One Thousand');
  assert.equal(rupeesInWords(41350), 'Forty-One Thousand and Three Hundred and Fifty');
});
test('lakh and crore', () => {
  assert.equal(rupeesInWords(100000), 'One Lakh');
  assert.equal(rupeesInWords(125000), 'One Lakh Twenty-Five Thousand');
  assert.equal(rupeesInWords(1234567), 'Twelve Lakh Thirty-Four Thousand and Five Hundred and Sixty-Seven');
  assert.equal(rupeesInWords(10000000), 'One Crore');
});
test('refuses anything that is not whole rupees', () => {
  for (const bad of [-1, 1.5, NaN, 'abc', 1e10]) assert.throws(() => rupeesInWords(bad));
});
test('amount line like the agreement', () => {
  assert.equal(amountLine(41300), '41,300/- (Forty-One Thousand and Three Hundred only)');
  assert.equal(amountLine(100000), '1,00,000/- (One Lakh only)');
});
