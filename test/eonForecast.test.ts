import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { eonForecast } from '../src/eonForecast.ts';
import type { Dashboard } from '../src/model.ts';

const sample: Pick<Dashboard, 'prices'|'eonReadings'|'eonSchedule'|'eonPayments'> = {
  prices: {electricity: [{from: '2023-08-20', perKwh: 0.30, annualBase: 120, source: 'Test'}]},
  eonReadings: [
    {meter: 'test', date: '2023-08-20', kwh: 100, reason: 'Start'},
    {meter: 'test', date: '2023-09-19', kwh: 160, reason: 'Reading'},
  ],
  eonSchedule: {
    through: '2023-10-10', meter: 'test', monthly: {day: 19, cents: 2600}, historyExpanded: true,
    rows: [
      {date: '2023-08-19', cents: 9000},
      {date: '2023-09-19', cents: 1800},
      {date: '2023-10-19', cents: 2000},
      {date: '2023-11-20', cents: 2100},
    ],
  },
};

test('uses exact days across the leap-year contract period and counts whole installments by due date', () => {
  const result = eonForecast(sample, '2023-10-10')!;
  assert.equal(result.endDate, '2024-08-20');
  assert.equal(result.charges, 33960);
  assert.equal(result.assumedPast, 1800);
  assert.equal(result.upcoming, 4100);
  assert.equal(result.projected, 9 * 2600);
  assert.equal(result.balance, 4660);
  assert.equal(result.breakEven, 2924);
});

test('uses confirmed payments through their import cutoff and preserves later scheduled amounts', () => {
  const result = eonForecast({
    ...sample, eonPayments: {through: '2023-10-01', rows: [{date: '2023-09-20', cents: 1700}]},
  }, '2023-10-19')!;
  assert.equal(result.confirmed, 1700);
  assert.equal(result.assumedPast, 2000);
  assert.equal(result.upcoming, 2100);
  assert.equal(result.remainingCount, 10);
});

test('clamps a monthly due day to month end and excludes the contract anniversary', () => {
  const result = eonForecast({
    ...sample,
    eonSchedule: {
      ...sample.eonSchedule!, monthly: {day: 31, cents: 2000},
      rows: [{date: '2024-01-30', cents: 2100}],
    },
  }, '2024-02-29')!;
  assert.equal(result.assumedPast, 4100);
  assert.equal(result.remainingCount, 5);
});

test('waits for the recurring installment before extending an older imported schedule', () => {
  assert.equal(eonForecast({
    ...sample, eonSchedule: {...sample.eonSchedule!, monthly: undefined},
  }, '2023-10-10'), undefined);
});

test('withholds the balance when only the collapsed schedule was imported', () => {
  assert.equal(eonForecast({
    ...sample, eonSchedule: {...sample.eonSchedule!, historyExpanded: undefined},
  }, '2023-10-10'), undefined);
});

test('credits earlier installments at their original amounts after history is expanded', () => {
  const result = eonForecast({
    ...sample,
    eonSchedule: {
      ...sample.eonSchedule!,
      rows: [{date: '2023-08-27', cents: 10000}, ...sample.eonSchedule!.rows],
    },
  }, '2023-10-10')!;
  assert.equal(result.assumedPast, 11800);
  assert.equal(result.balance, -5340);
});
