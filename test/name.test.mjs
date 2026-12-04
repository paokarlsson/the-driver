import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractName } from '../js/name.js';

test('pulls the name out of what people actually say', () => {
  const cases = {
    'Pär': 'Pär',
    'pär': 'Pär',
    'My name is Pär.': 'Pär',
    "I'm Anna-Karin": 'Anna-Karin',
    'Jag heter Björn Ek': 'Björn Ek',
    'öh jag heter pär': 'Pär',
    'call me Ishmael': 'Ishmael',
    'Hej, det är Lisa': 'Lisa',
    'I really do not want to tell you that': null,
    '': null,
    '1234': null,
  };
  for (const [said, want] of Object.entries(cases)) assert.equal(extractName(said), want, said);
});
