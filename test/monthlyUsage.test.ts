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

test('keeps internal signed error and bounds for allocated meter use',async()=>{
  const {meterDiagnostics}=await import('../src/expectations.ts');
  const day=86400000;
  const intervals=[{start:0,end:day,delta:2,rate:2},{start:day,end:2*day,delta:6,rate:6}];
  const result=meterDiagnostics(intervals,0,2*day);
  assert.deepEqual(result.allocation,{count:1,mae:2,bias:2});
  assert.deepEqual(result.forecast,{count:1,mae:4,bias:-4});
  assert.deepEqual(meterDiagnostics(intervals,day/2,2*day).bounds,{lower:6,upper:8,estimate:7});
});
