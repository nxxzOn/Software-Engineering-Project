'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { hashPassword, verifyPassword } = require('../password-security');
const { createTrainScheduleService } = require('../train-schedules');
const row = { trainID: 'TR-01', availableSeats: 2, totalCapacity: 4 };
function healthy(r) { assert.equal(r.source, 'live'); assert.equal(r.bookingAllowed, true); assert.deepEqual(r.trains, [row]); }
test('NF-01A: salted password storage and verification', async t => {
  const password = 'MetroSecure#2026';
  const [a,b] = await Promise.all([hashPassword(password), hashPassword(password)]);
  assert.match(a, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.match(b, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.notEqual(a.split('$')[1], b.split('$')[1]);
  assert.ok(!a.includes(password) && !b.includes(password));
  assert.equal(await verifyPassword(password,a),true);
  assert.equal(await verifyPassword('Incorrect#2026',a),false);
  t.diagnostic('Two distinct salts; no plaintext; correct/wrong verification passed.');
});
test('NF-02A: schedule service latency (20 measured calls)', async t => {
  const service = createTrainScheduleService({fetchTrains: async () => ({data:[row],error:null})});
  healthy(await service.getTrainSchedulesWithFallback());
  const times=[];
  for(let i=0;i<20;i++){const start=performance.now(); healthy(await service.getTrainSchedulesWithFallback()); times.push(performance.now()-start);}
  times.sort((a,b)=>a-b); const p95=times[18];
  t.diagnostic('n=20; p95='+p95.toFixed(3)+' ms; limit=500 ms'); assert.ok(p95<=500);
});
test('NF-03A: 50 concurrent schedule calls share one upstream fetch', async t => {
  let calls=0;
  const service=createTrainScheduleService({fetchTrains:async()=>{calls++; await new Promise(r=>setTimeout(r,20)); return {data:[row],error:null};}});
  const start=performance.now(); const results=await Promise.all(Array.from({length:50},()=>service.getTrainSchedulesWithFallback()));
  const elapsed=performance.now()-start; results.forEach(healthy); assert.equal(calls,1);
  results[0].trains[0].availableSeats=0; assert.equal(results[1].trains[0].availableSeats,2);
  t.diagnostic('50/50 valid; upstream calls='+calls+'; elapsed='+elapsed.toFixed(3)+' ms; limit=5000 ms'); assert.ok(elapsed<=5000);
});
test('NF-04A: outage fallback, cache expiry, and recovery', async t => {
  let now=1700000000000, offline=false;
  const service=createTrainScheduleService({now:()=>now,cacheTtlMs:300000,fetchTrains:async()=>offline?{error:{message:'network failure'},status:503}:{data:[row],error:null}});
  healthy(await service.getTrainSchedulesWithFallback()); offline=true; now+=1000;
  const cached=await service.getTrainSchedulesWithFallback(); assert.equal(cached.source,'cache'); assert.equal(cached.bookingAllowed,false); assert.deepEqual(cached.trains,[row]);
  now+=300000; await assert.rejects(service.getTrainSchedulesWithFallback(),{status:503}); offline=false;
  healthy(await service.getTrainSchedulesWithFallback());
  t.diagnostic('Live -> read-only cache -> expired cache rejected (503) -> live recovery.');
});
