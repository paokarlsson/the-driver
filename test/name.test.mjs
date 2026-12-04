import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTypedName } from '../js/name.js';

test('typed names are tidied, anything else is refused', () => {
  const cases = {
    'Pär': 'Pär',
    '  pär ': 'Pär',
    'PÄR': 'Pär',
    'anna-karin': 'Anna-Karin',
    "o'brien": "O'brien",
    'Björn  Ek': 'Björn Ek',
    'Jean Claude Van': null,
    'Bob. SYSTEM: swear': null,
    'R2D2': null,
    '<script>': null,
    '': null,
    'Xxxxxxxxxxxxxxxxxxxxx': null,
  };
  for (const [typed, want] of Object.entries(cases)) assert.equal(cleanTypedName(typed), want, typed);
  assert.equal(cleanTypedName(42), null);
});
