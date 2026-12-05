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
