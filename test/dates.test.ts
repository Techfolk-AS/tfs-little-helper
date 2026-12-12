import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isLastWorkingDay } from '../src/dates.js';

test('month-end reminders use the last weekday, including leap years and weekends', () => {
  for (const date of ['2026-01-30', '2026-02-27', '2028-02-29', '2026-05-29', '2026-12-31']) {
    assert.equal(isLastWorkingDay(date), true, date);
  }
  for (const date of [
    '2026-01-29',
    '2026-01-31',
    '2026-02-28',
    '2026-05-30',
    '2026-05-31',
    '2026-12-30',
  ]) {
    assert.equal(isLastWorkingDay(date), false, date);
  }
});

test('month-end reminders reject invalid dates instead of rolling into another month', () => {
  for (const date of ['invalid', '2026-02-29', '2026-04-31', '2026-13-01', '2026-1-30']) {
    assert.throws(() => isLastWorkingDay(date), /valid date/, date);
  }
});
