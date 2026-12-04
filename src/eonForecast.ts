import type { Dashboard } from './model.ts';
import { electricityCost } from './pricing.ts';

const dayMs = 86_400_000;
const iso = (date: number) => new Date(date).toISOString().slice(0, 10);

function dueDate(year: number, month: number, day: number) {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(day, lastDay));
}

export function eonForecast(
  {eonReadings, eonSchedule, eonPayments, prices}: Pick<Dashboard, 'eonReadings'|'eonSchedule'|'eonPayments'|'prices'>,
  today: string,
) {
  if (!eonSchedule || (!eonSchedule.historyExpanded && !eonPayments)) return;
  const readings = eonReadings.filter(row => row.meter === eonSchedule.meter && row.date <= today);
  const startDate = prices?.electricity?.map(tariff => tariff.from).sort()
    .find(date => readings.some(row => row.date === date));
  if (!prices || !startDate) return;
  const start = Date.parse(startDate);
  const firstDay = new Date(start);
  const end = dueDate(firstDay.getUTCFullYear() + 1, firstDay.getUTCMonth(), firstDay.getUTCDate());
  const endDate = iso(end);
  const totals = new Map<string, number>();
  for (const {date, kwh} of readings) {
    if (date < startDate || date > endDate) continue;
    if (totals.has(date) && totals.get(date) !== kwh) return;
    totals.set(date, kwh);
  }
  const points = [...totals].sort(([a],[b]) => a.localeCompare(b));
  if (points.length < 2) return;

  let cost = 0;
  let previousDate = start;
  let previousKwh = points[0][1];
  const baseYearDays = (end - start) / dayMs;
  for (const [date,kwh] of points.slice(1)) {
    const time = Date.parse(date);
    const intervalCost = electricityCost(prices, kwh - previousKwh, previousDate, time, baseYearDays);
    if (intervalCost === undefined) return;
    cost += intervalCost;
    previousDate = time;
    previousKwh = kwh;
  }
  if (previousDate < end) {
    const dailyUse = (previousKwh - points[0][1]) / ((previousDate - start) / dayMs);
    cost += electricityCost(prices, dailyUse * ((end - previousDate) / dayMs), previousDate, end, baseYearDays)!;
  }

  const inPeriod = ({date}: {date: string}) => date >= startDate && date < endDate;
  const listed = eonSchedule.rows.filter(inPeriod);
  const lastListedDate = eonSchedule.rows.map(row => row.date).sort().at(-1);
  if (!lastListedDate) return;
  const confirmed = eonPayments?.rows.filter(row => inPeriod(row) && row.date <= eonPayments.through && row.date <= today) ?? [];
  const coveredThrough = eonPayments?.through ?? '';
  const assumed = listed.filter(row => row.date > coveredThrough && row.date <= today);
  const upcoming = listed.filter(row => row.date > today);
  const projected = [];
  if (lastListedDate < endDate) {
    const monthly = eonSchedule.monthly;
    // Older snapshots only recorded dated amounts. Wait for the recurring terms
    // before extending those snapshots beyond their last published installment.
    if (!monthly) return;
    const tail = new Date(Math.max(start, Date.parse(lastListedDate), Date.parse(coveredThrough || startDate)));
    for (let month = tail.getUTCMonth(); ; month++) {
      const due = dueDate(tail.getUTCFullYear(), month, monthly.day);
      if (due >= end) break;
      // The portal's last listed date can move within its billing month.
      if (month === tail.getUTCMonth() && iso(due).slice(0, 7) === lastListedDate.slice(0, 7)) continue;
      if (due <= tail.getTime()) continue;
      projected.push({date: iso(due), cents: monthly.cents});
    }
  }

  const sum = (rows: {cents: number}[]) => rows.reduce((total,row) => total + row.cents, 0);
  const assumedPast = sum(assumed) + sum(projected.filter(row => row.date <= today));
  const remainingProjected = projected.filter(row => row.date > today);
  const paid = sum(confirmed) + assumedPast;
  const payments = paid + sum(upcoming) + sum(remainingProjected);
  const charges = Math.round(cost * 100);
  const remainingCount = upcoming.length + remainingProjected.length;
  return {
    endDate, lastReading: iso(previousDate), charges, payments,
    confirmed: sum(confirmed), assumedPast, upcoming: sum(upcoming),
    projected: sum(remainingProjected), remainingCount,
    balance: charges - payments,
    breakEven: remainingCount ? Math.ceil(Math.max(0, charges - paid) / remainingCount) : undefined,
  };
}
