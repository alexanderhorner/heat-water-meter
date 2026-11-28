import { chromium } from 'playwright-core';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const data = mkdtempSync(join(tmpdir(),'heat-water-e2e-'));
const port = Number(process.env.TEST_PORT ?? 18820);
const base=`http://localhost:${port}`;
const env={...process.env,METER_DATA_DIR:data,PORT:String(port),METER_ORIGIN:base};
const code=execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','server/admin.ts','setup-code'],{env,encoding:'utf8'}).trim();
execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',`import {openDatabase,saveCapture} from './server/db.ts';const db=openDatabase(process.env.METER_DATA_DIR+'/meter.sqlite'); const r={scope:'test',series:'heat:monthly',label:'Heating',metric:'heat',period:'2026-09',unit:'kWh',value:72,role:'usage'};saveCapture(db,{scopes:[{id:'test',label:'Test home'}],readings:[r,{...r,period:'2026-10',value:85},{...r,series:r.series+':estimate',period:'2026-11',role:'estimate',value:96}],snapshots:[]},Date.now());db.close();`],{env});
const service=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server/index.ts'],{env,stdio:['ignore','inherit','inherit']});
let b;
try {
 for (let i = 0; i < 30; i++) {
   if (await fetch(base + '/api/health').then((response) => response.ok).catch(() => false)) break;
   await new Promise((resolve) => setTimeout(resolve, 150));
 }
 assert.equal((await fetch(base + '/api/health')).status, 200);
 assert.equal((await fetch(base+'/api/dashboard')).status,401);
 assert.equal((await fetch(base+'/api/passkeys/register/options',{method:'POST',headers:{origin:'https://elsewhere.invalid'}})).status,403);
 b=await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
 const page=await b.newPage({ viewport:{width:1440,height:960} });
 const errors=[]; page.on('pageerror',error=>errors.push(error.message));
 const dev=await page.context().newCDPSession(page);
 await dev.send('WebAuthn.enable');
 await dev.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
 await page.goto(base);
 await page.getByLabel('Setup code').fill('wrong');
 await page.getByRole('button',{name:'Create passkey'}).click();
 await page.getByRole('alert').waitFor(); assert.match(await page.getByRole('alert').innerText(), /setup code/);
 await page.getByLabel('Setup code').fill(code);
 await page.getByRole('button',{name:'Create passkey'}).click();
 await page.getByRole('heading',{name:'Usage overview'}).waitFor({timeout:15000});
 await page.getByLabel('Time range').selectOption('all');
 assert.match(await page.locator('.legend').innerText(), /BRUNATA estimates/);
 await page.getByText('View values').click();
 await page.getByRole('cell',{name:'85 kWh'}).waitFor();
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
 await page.getByRole('button',{name:'Settings'}).click();
 await page.getByRole('heading',{name:'Source connection'}).waitFor();
 const exported=await page.request.get(base+'/api/export'); assert.equal(exported.status(),200); assert.equal((await exported.json()).readings.length,3);
 await page.getByRole('button',{name:'Sign out'}).click();
 await page.getByRole('heading',{name:'Unlock your dashboard'}).waitFor();
 assert.equal((await page.request.get(base+'/api/dashboard')).status(),401);
 await page.getByRole('button',{name:'Sign in with passkey'}).click();
 await page.getByRole('heading',{name:'Settings'}).waitFor();
 assert.equal(await page.evaluate(async()=>!!await navigator.serviceWorker.getRegistration()),true);
 assert.deepEqual(errors,[]);
 console.log('Verified passkey enrollment, sign-out, sign-in, data protection, chart filters, archive download and service worker.');
} finally {
 await b?.close(); if (service.exitCode === null) { service.kill('SIGTERM'); await new Promise(r=>service.once('exit',r)); } rmSync(data,{recursive:true,force:true});
}
