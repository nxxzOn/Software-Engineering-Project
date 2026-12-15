const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createApp } = require('../server');
const { createTrainScheduleService } = require('../train-schedules');
const { databaseFixture } = require('../test-support/database.cjs');
let server, app, base;
before(async () => {
  const fixture = databaseFixture();
  app = createApp({ supabaseClient: {}, databaseClient: fixture.database, scheduleService: createTrainScheduleService({ fetchTrains: async () => ({ data: fixture.tables.trains, error: null }) }) });
  await new Promise((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', resolve);
    server.once('error', reject);
  });
  base = 'http://127.0.0.1:'+server.address().port;
});
after(async () => {
  app?.locals.dispose?.();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
async function request(path = '/api/trains') {
  const start = performance.now();
  const response = await fetch(base + path, { signal: AbortSignal.timeout(10000) });
  const body = await response.json();
  return { status: response.status, headers: response.headers, body, ms: performance.now() - start };
}
function healthy(result) {
  assert.equal(result.status, 200);
  assert.equal(result.body.source, 'live');
  assert.equal(result.body.bookingAllowed, true);
  assert.equal(result.body.trains.length, 1);
  assert.equal(result.body.trains[0].trainID, 'TR-01');
}
test('NF-01B Security: prevent direct account access and caching', async () => {
  const result = await request('/api/passenger_users');
  assert.equal(result.status, 410);
  assert.deepEqual(Object.keys(result.body), ['message']);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.headers.get('x-powered-by'), null);
  console.log('NF-01B: HTTP 410; no-store; no framework disclosure');
});
test('NF-02B Performance: 20 sequential requests, p95 <= 500 ms', async () => {
  healthy(await request());
  const times = [];
  for (let i = 0; i < 20; i++) { const r = await request(); healthy(r); times.push(r.ms); }
  times.sort((a,b) => a-b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log('NF-02B: p95='+p95.toFixed(2)+' ms; n='+times.length);
  assert.ok(p95 <= 500);
});
test('NF-03B Load: 50 concurrent requests, all successful within 5 seconds', async () => {
  const start = performance.now();
  const results = await Promise.all(Array.from({ length: 50 }, () => request()));
  const elapsed = performance.now() - start;
  const success = results.filter(r => r.status === 200).length;
  console.log('NF-03B: '+success+'/50 HTTP 200; elapsed='+elapsed.toFixed(2)+' ms');
  results.forEach(healthy);
  assert.ok(elapsed <= 5000);
});
test('NF-04B Reliability: 100 consecutive requests after load', async () => {
  let success = 0;
  for (let i = 0; i < 100; i++) { healthy(await request()); success++; }
  console.log('NF-04B: '+success+'/100 successful after load');
  assert.equal(success, 100);
});
