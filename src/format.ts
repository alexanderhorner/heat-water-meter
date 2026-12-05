export const quantity = new Intl.NumberFormat('de-DE',{maximumFractionDigits:2});
export const volume = new Intl.NumberFormat('de-DE',{maximumFractionDigits:3});
export const meterTotal = new Intl.NumberFormat('de-DE',{maximumFractionDigits:6});
export const rate = new Intl.NumberFormat('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2});
const currency = new Intl.NumberFormat('de-DE',{style:'currency',currency:'EUR'});

export function money(value:number) {
  return currency.format(Math.abs(value)<.005 ? 0 : value);
}

export function parseMeterInput(value:FormDataEntryValue|null) {
  const text=String(value??'').trim();
  if (!text) return;
  if (!/^\d+(?:,\d{1,6})?$/.test(text)) throw new Error('Use a decimal comma, for example 29,851. Leave out thousands separators.');
  const result=Number(text.replace(',','.'));
  if (!Number.isFinite(result) || result>Number.MAX_SAFE_INTEGER) throw new Error('Enter a valid meter reading.');
  return result;
}
