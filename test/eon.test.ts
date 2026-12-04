import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { parseEonReadings } from '../server/eon.ts';

test('reads published E.ON meter totals with German punctuation and dates', () => {
  const values = parseEonReadings(`Zählernummer: 
SYNTHETIC-001
Geben Sie Ihren Zählerstand ein.
am 03.11.2026 abgelesen
Zählerstand:
8.431\u00a0kWh
Ablesegrund: Zwischenablesung
am 04.09.2026 abgelesen
Zählerstand:
8.010,50 kWh
Ablesegrund: Lieferbeginn`);
  assert.deepEqual(values.map(({ date, kwh, reason }) => [date, kwh, reason]), [
    ['2026-11-03', 8431, 'Zwischenablesung'],
    ['2026-09-04', 8010.5, 'Lieferbeginn'],
  ]);
  assert.equal(values[0].meter, values[1].meter);
  assert.notEqual(values[0].meter, 'SYNTHETIC-001');
});

test('rejects login pages and invalid reading dates', () => {
  assert.throws(() => parseEonReadings('Melden Sie sich bei Mein E.ON an.'));
  assert.throws(() => parseEonReadings('Zählernummer: FAKE\nam 31.02.2026 abgelesen\nZählerstand: 5 kWh\nAblesegrund: Zwischenablesung'));
});

test('accepts explicit posted payments and ignores scheduled instalments', async () => {
  const { postedPayments } = await import('../server/eon.ts');
  assert.deepEqual(postedPayments([
    ['02.11.2026', 'Zahlungseingang', '71,25 €'],
    ['02.12.2026', 'Abschlag fällig', '71,25 €'],
  ]), [{ date: '2026-11-02', cents: 7125 }]);
});

test('reads dated installments from the E.ON Abschlag page', async () => {
  const { scheduledPayments } = await import('../server/eon.ts');
  assert.deepEqual(scheduledPayments('Aktueller Abschlag: 60 €\nam 10.11.2026 fällig\nBetrag: 60,00 €'), [
    {date:'2026-11-10', cents:6000},
  ]);
});
