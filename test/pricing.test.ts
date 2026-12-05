import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { electricityCost, readingPrice, reference } from '../src/pricing.ts';

test('splits consumption and standing charges across a tariff change',()=>{
  const prices = {electricity:[{from:'2026-02-01',perKwh:.25,annualBase:365,source:'Synthetic tariff'}]};
  const cost=electricityCost(prices,100,Date.parse('2026-01-31'),Date.parse('2026-02-02'));
  assert.equal(cost,50*reference.electricity+12.5+1);
  assert.equal(electricityCost(prices,-1,0,1),undefined);
});

test('retains the benchmark denominator and distinguishes water from its heating energy',()=>{
  const prices={water:{perM3:4,source:'Fixture'},heat:{perKwh:.1,source:'Fixture'}};
  assert.equal(readingPrice(prices,{metric:'heat',value:4,unit:'kWh je m²'}),'≈ 0,40\u00a0€/m²');
  assert.equal(readingPrice(prices,{metric:'hotWater',value:1,unit:'m³'}),'≈ 9,23\u00a0€');
  assert.equal(readingPrice(prices,{metric:'coldWater',value:1,unit:'m³'}),'≈ 4,00\u00a0€');
  assert.equal(readingPrice(prices,{metric:'hotWater',value:1,unit:'kWh'}),'≈ 0,10\u00a0€');
});

test('prices archived water and heat quantities without changing counts or dates',async()=>{
  const {pricedNotice}=await import('../src/pricing.ts');
  assert.equal(pricedNotice({}, {title:'Weekly report',kind:'weekly',body:'2 readings. Heating 100 kWh · Cold water 2 m³'}),'2 readings. Heating 100 kWh (≈ 11,58\u00a0€) · Cold water 2 m³ (≈ 9,54\u00a0€)');
});

test('rates follow the measured intervals and standing charges follow the Berlin calendar', async()=>{
  const {meterCost}=await import('../src/meterCosts.ts');
  const {berlinMidnight,dayMs}=await import('../src/calendar.ts');
  const prices={electricity:[
    {from:'2028-01-01',perKwh:.2,annualBase:366,source:'Fixture'},
    {from:'2028-03-26',perKwh:.4,annualBase:366,source:'Fixture'},
  ]};
  const start=berlinMidnight('2028-03-25'), split=berlinMidnight('2028-03-26'), end=berlinMidnight('2028-03-27');
  assert.equal(meterCost(prices,'electricity',start,end,100,[
    {start,end:split,delta:80,rate:80}, {start:split,end,delta:20,rate:20*dayMs/(end-split)},
  ]),26);
});

test('uses decimal commas and hides floating-point tails at meter precision',async()=>{
  const {volume,money,parseMeterInput}=await import('../src/format.ts');
  assert.equal(volume.format(29.851-29.842),'0,009');
  assert.equal(money(-0.001),'0,00\u00a0€');
  assert.equal(parseMeterInput('29,851'),29.851);
  assert.throws(()=>parseMeterInput('29.851'),/decimal comma/);
  assert.throws(()=>parseMeterInput('1.000,25'),/decimal comma/);
});
