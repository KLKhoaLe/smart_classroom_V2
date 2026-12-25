import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSlots, compare, formatDuration, formatPeriod, samePolicy, shiftDay } from '../lib/reports.ts';

test('chart keeps every slot and leaves gaps where nothing was measured', () => {
  const row = (bucket, temperature) => ({ bucket, temperature, humidity: null, co2_ppm: null, kwh: null });
  const day = chartSlots({ type: 'DAILY', first_day: '2026-12-24', series: [row('2026-12-24T08:00', 29)] }, 'temperature');
  assert.equal(day.length, 24);
  assert.deepEqual([day[8], day[9]], [{ label: '08:00', value: 29 }, { label: '09:00', value: null }]);
  const week = chartSlots({ type: 'WEEKLY', first_day: '2026-12-28', series: [row('2027-01-01T00:00', 27)] }, 'temperature');
  assert.deepEqual([week.length, week[4]], [7, { label: '01/01', value: 27 }]);
});
test('period labels, navigation and comparison', () => {
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(formatPeriod('2026-12-24', '2026-12-24'), '24/12/2026');
  assert.equal(formatPeriod('2026-12-21', '2026-12-27'), '21/12 – 27/12/2026');
  assert.equal(compare(29, 27.5, 1), '▲ tăng 1,5 so với kỳ trước');
  assert.equal(compare(27, 27.04, 1), 'Bằng kỳ trước');
  assert.equal(compare(27, undefined, 1), null);
  assert.equal(formatDuration(3660), '1 giờ 1 phút');
  assert.equal(formatDuration(30), 'dưới 1 phút');
});
test('policy comparison looks at the thresholds only', () => {
  const p = { temperature_on: 30, temperature_off: 28, humidity_on: 75, co2_on: 1200, light_on_below: 30 };
  assert.equal(samePolicy(p, { ...p, command_ttl_seconds: 90 }), true);
  assert.equal(samePolicy(p, { ...p, co2_on: 1100 }), false);
});
