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

test('reads the recurring E.ON amount and due day alongside the listed dates', async () => {
  const { monthlyInstallment, scheduledPayments } = await import('../server/eon.ts');
  assert.deepEqual(monthlyInstallment('Aktueller Abschlag: 61,25 €\nFälligkeit: Jeden 31. eines Monats'), {day: 31, cents: 6125});
  assert.deepEqual(monthlyInstallment('Aktueller Abschlag: 60 €\nFälligkeit: Jeden 6. eines Monats'), {day: 6, cents: 6000});
  assert.equal(monthlyInstallment('Aktueller Abschlag: 60 €'), undefined);
  const row = 'am 05.01.2027 fällig\nBetrag: 60,00 €';
  assert.equal(scheduledPayments(row+'\n'+row).length, 1);
  assert.throws(() => scheduledPayments(row+'\n'+row.replace('60,00','61,00')));
});
