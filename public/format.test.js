import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, lines, limitsWorth, parseTime, standupDue } from './format.js';

test('dayLabel names today and yesterday', () => {
  const today = new Date(2026, 11, 29, 15).getTime();
  assert.match(dayLabel(new Date(2026, 11, 29, 9).getTime(), today), /^Today · /);
  assert.match(dayLabel(new Date(2026, 11, 28, 9).getTime(), today), /^Yesterday · /);
  assert.doesNotMatch(dayLabel(new Date(2026, 11, 20, 9).getTime(), today), /Today|Yesterday/);
});

test('lines and limitsWorth', () => {
  assert.equal(lines(1200, 30), '+1,200 −30');
  assert.equal(lines(null, null), '');
  assert.equal(limitsWorth(0), null);
  assert.equal(limitsWorth(4), '4% of a 5-hour limit');
  assert.equal(limitsWorth(140), '1.4 five-hour limits');
  assert.equal(limitsWorth(40), '40% of a 5-hour limit');
});

test('the morning notification is due once a day after its time', () => {
  assert.equal(parseTime('08:30'), 510);
  assert.equal(parseTime('junk'), 540);
  const at = (h, m) => new Date(2026, 11, 29, h, m).getTime();
  assert.equal(standupDue(at(8, 59), '09:00', null).due, false);
  const r = standupDue(at(9, 0), '09:00', null);
  assert.equal(r.due, true);
  assert.equal(r.today, '2026-12-29');
  assert.equal(standupDue(at(15, 0), '09:00', '2026-12-29').due, false);
  assert.equal(standupDue(at(15, 0), '09:00', '2026-12-28').due, true);
});
