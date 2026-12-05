import { createContext, useContext } from 'react';
import { readingPrice, reference, type Prices } from './pricing';
export const Pricing = createContext<Prices>({});
export function PriceNotes() {
  const prices = useContext(Pricing);
  return <details className="price-notes"><summary>How costs are estimated</summary>
    <dl><dt>Electricity</dt><dd>{prices.electricity?.map(t=><p key={t.from}>{t.source} · from {t.from}{t.until && ' until '+t.until} · {(100*t.perKwh).toFixed(2)} ct/kWh + €{t.annualBase.toFixed(2)}/year, prorated by day.</p>)}Outside verified tariff periods, German household average · 37.97 ct/kWh including standing charges.</dd>
    <dt>Heat</dt><dd>{prices.heat?.source??'German household gas price used as a heat-cost proxy'} · {((prices.heat?.perKwh??reference.heat)*100).toFixed(2)} ct/kWh. Building losses and the landlord’s allocation can change your bill.</dd>
    <dt>Water</dt><dd>{prices.waterTariffs?.map(t=><p key={t.from}>{t.from} · €{t.perM3.toFixed(2)}/m³ · {t.source}</p>)}{prices.water?.source??'German reference · drinking water €2.06 + wastewater €2.71'} · €{(prices.water?.perM3??reference.water).toFixed(2)}/m³. Hot water includes an estimated 52.3 kWh/m³ for a 45 °C temperature rise. Its energy-only figure overlaps that estimate. Shared fixed fees are excluded.</dd></dl>
    <p>Meter totals are priced by the change since an earlier reading. Historical heat and water use is valued at the displayed rates. Building comparisons retain their original denominator.</p>
    <p><a href="https://www.destatis.de/DE/Presse/Pressemitteilungen/2026/09/PD26_345_61243.html">Energy reference · H1 2026</a> · <a href="https://www.destatis.de/DE/Themen/Gesellschaft-Umwelt/Umwelt/Wasserwirtschaft/_inhalt.html">Water references · 2025</a></p></details>;
}

export function useReadingPrice() {
  const prices = useContext(Pricing);
  return (row: Parameters<typeof readingPrice>[1]) => readingPrice(prices,row);
}
