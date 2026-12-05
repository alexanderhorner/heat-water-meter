import { createContext, useContext } from 'react';
import { readingPrice, reference, type Prices } from './pricing';
import { money, rate, quantity } from './format';
export const Pricing = createContext<Prices>({});

export function PriceNotes() {
  const prices = useContext(Pricing);
  const label = (source:string) => source.replace(/€(\d+\.\d{2})\b/g,(_,value)=>money(Number(value)));
  return <details className="price-notes"><summary>How costs are estimated</summary>
    <dl><dt>Electricity</dt><dd>{prices.electricity?.map(t=><p key={t.from}>{label(t.source)} · from {t.from}{t.until && ' until '+t.until} · {rate.format(100*t.perKwh)} ct/kWh + {money(t.annualBase)}/year, prorated by day.</p>)}Outside tariff periods · German household average of {rate.format(100*reference.electricity)} ct/kWh including standing charges.</dd>
    <dt>Heat</dt><dd>{prices.heat?.source?label(prices.heat.source):'German household gas price used as a heat-cost proxy'} · {rate.format((prices.heat?.perKwh??reference.heat)*100)} ct/kWh. Building losses and the landlord’s allocation can change your bill.</dd>
    <dt>Water</dt><dd>{prices.waterTariffs?.map(t=><p key={t.from}>{t.from} · {money(t.perM3)}/m³ · {label(t.source)}</p>)}{prices.water?.source?label(prices.water.source):'German drinking water and wastewater reference'} · {money(prices.water?.perM3??reference.water)}/m³. Hot water includes an estimated {quantity.format(reference.hotWaterKwh)} kWh/m³ for a 45 °C temperature rise. Its energy-only figure overlaps that estimate. Shared fixed fees are excluded.</dd></dl>
    <p>Meter totals are priced by the change since an earlier reading. Building comparisons retain their original denominator.</p>
    <p><a href="https://www.destatis.de/DE/Presse/Pressemitteilungen/2026/09/PD26_345_61243.html">Energy reference · H1 2026</a> · <a href="https://www.destatis.de/DE/Themen/Gesellschaft-Umwelt/Umwelt/Wasserwirtschaft/_inhalt.html">Water references · 2025</a></p></details>;
}

export function useReadingPrice() {
  const prices = useContext(Pricing);
  return (row: Parameters<typeof readingPrice>[1]) => readingPrice(prices,row);
}
