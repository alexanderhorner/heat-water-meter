const clock = new Intl.DateTimeFormat('en-GB',{
  timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
export const berlinDay = new Intl.DateTimeFormat('en-CA',{
  timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
});
export const dayMs = 86_400_000;

export function berlinMidnight(date:string) {
  const utc=Date.parse(date+'T00:00:00Z');
  const [hours,minutes]=clock.format(utc).split(':').map(Number);
  return utc-(hours*60+minutes)*60_000;
}

export function addDays(date:string, days:number) {
  return new Date(Date.parse(date)+days*dayMs).toISOString().slice(0,10);
}
