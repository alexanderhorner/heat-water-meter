import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {meterMonth} from '../src/monthlyUsage.ts';
test('uses meter intervals only when both boundaries are covered',()=>{
  const points=[{day:'2026-09-21',value:100},{day:'2026-10-11',value:140},{day:'2026-11-10',value:200}];
  assert.ok(Math.abs(meterMonth(points,'2026-10')! - (20+60*505/721))<1e-8);
  assert.equal(meterMonth(points.slice(0,2),'2026-10'),undefined);
  assert.equal(meterMonth([...points,{day:'2026-10-11',value:135}],'2026-10'),undefined);
  assert.equal(meterMonth([...points.slice(0,2),{day:'2026-11-10',value:60}],'2026-10'),undefined);
});

test('aligns calendar periods and matches ISO weekdays for year-over-year weeks',async()=>{
  const {periodWindow,comparisonWindow}=await import('../src/usagePeriods.ts');
  assert.deepEqual(periodWindow('week','2026-03-29'),['2026-03-23','2026-03-30']);
  assert.deepEqual(comparisonWindow('week','2026-03-23','year'),['2025-03-24','2025-03-31']);
  assert.deepEqual(comparisonWindow('year','2026-01-01','previous'),['2025-01-01','2026-01-01']);
});
