import type { Dashboard } from './model';
import { eonForecast } from './eonForecast';
import { money } from './pricing';

const berlinDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
});

function balanceLabel(cents: number) {
  return cents > 0 ? 'Nachzahlung' : cents < 0 ? 'Guthaben' : 'Balanced';
}

export function EonBalance({dashboard}: {dashboard: Dashboard}) {
  const forecast = eonForecast(dashboard, berlinDate.format(new Date()));
  const bonus = dashboard.prices?.electricityBonus;
  const afterBonus = forecast && bonus !== undefined ? forecast.balance - Math.round(bonus * 100) : undefined;
  return <section className="panel eon-balance">
    <h2>E.ON electricity balance</h2>
    {!forecast ? <p>{!dashboard.eonSchedule?.historyExpanded && !dashboard.eonPayments
      ? 'Waiting for E.ON’s installment history before estimating the balance.'
      : 'A first-year estimate needs comparable meter readings, tariff data and E.ON’s installment schedule.'}</p> : <>
      <p><strong className="metric-value">{money(Math.abs(forecast.balance) / 100)}</strong> Estimated {balanceLabel(forecast.balance)}</p>
      <dl>
        <div><dt>Estimated electricity charges</dt><dd>{money(forecast.charges / 100)}</dd></div>
        <div><dt>Total expected installments</dt><dd>{money(forecast.payments / 100)}</dd></div>
        {dashboard.eonPayments && <div><dt>Confirmed payments</dt><dd>{money(forecast.confirmed / 100)}</dd></div>}
        <div><dt>Past installments assumed paid</dt><dd>{money(forecast.assumedPast / 100)}</dd></div>
        <div><dt>Upcoming installments listed by E.ON</dt><dd>{money(forecast.upcoming / 100)}</dd></div>
        <div><dt>Later installments at E.ON’s current rate</dt><dd>{money(forecast.projected / 100)}</dd></div>
        {forecast.breakEven !== undefined && <div><dt>Average needed across {forecast.remainingCount} remaining installments</dt><dd>{money(forecast.breakEven / 100)}</dd></div>}
      </dl>
      <p>First contract year ends {forecast.endDate}. Usage after the {forecast.lastReading} reading follows your average daily use. E.ON schedule checked {dashboard.eonSchedule?.through}.</p>
      <p>Past installments are based on the available E.ON records.</p>
    </>}
    {bonus !== undefined && <p>First-bill bonus if eligible · {money(bonus)}
      {afterBonus !== undefined && ' · Estimated '+balanceLabel(afterBonus)+' '+money(Math.abs(afterBonus) / 100)+' if credited'}
    </p>}
  </section>;
}
