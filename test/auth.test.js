const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');
const { databaseFixture, login } = require('../test-support/database.cjs');

async function fixture(t, trains = []) {
    const data = databaseFixture();
    const app = createApp({ databaseClient: data.database, scheduleService: {
        getTrainSchedulesWithFallback: async () => ({ trains, source: 'live', bookingAllowed: true })
    } });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { app.locals.dispose(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    await once(server, 'listening');
    return { ...data, base: `http://127.0.0.1:${server.address().port}` };
}

const post = (base, path, body, headers = {}) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});

test('login compares credentials on the server and does not return passwords', async t => {
    const f = await fixture(t);
    const response = await post(f.base, '/api/login', { username: 'RIDER', password: 'test-pass', portal: 'passenger' });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.account.password, undefined);
    assert.equal(data.role, 'passenger');
    assert.match(data.token, /^[a-f0-9]{64}$/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('invalid passwords and the removed hardcoded admin login are rejected', async t => {
    const f = await fixture(t);
    for (const body of [
        { username: 'rider', password: 'wrong', portal: 'passenger' },
        { username: 'admin', password: 'admin123', portal: 'staff_portal' }
    ]) assert.equal((await post(f.base, '/api/login', body)).status, 401);
});

test('unauthenticated mutations and fake bearer tokens are rejected', async t => {
    const f = await fixture(t);
    assert.equal((await post(f.base, '/api/book', {})).status, 401);
    assert.equal((await post(f.base, '/api/trains', {}, { Authorization: 'Bearer ' + 'f'.repeat(64) })).status, 401);
    assert.equal(f.calls.some(call => call.rpc), false);
});

test('passengers cannot use admin or employee endpoints', async t => {
    const f = await fixture(t);
    const headers = await login(f.base);
    for (const path of ['/api/staff', '/api/reports', '/api/admin/passengers']) {
        assert.equal((await fetch(f.base + path, { headers })).status, 403);
    }
    assert.equal((await fetch(f.base + '/api/tickets/1/confirm', { method: 'PATCH', headers })).status, 403);
    assert.equal((await post(f.base, '/api/trains', {}, headers)).status, 403);
});

test('server derives employee role from the database, not the requested role', async t => {
    const f = await fixture(t);
    const headers = await login(f.base, 'worker', 'staff-pass', 'staff_portal');
    assert.equal((await fetch(f.base + '/api/staff', { headers })).status, 403);
    assert.equal((await fetch(f.base + '/api/tickets/1/confirm', { method: 'PATCH', headers })).status, 200);
});

test('passenger tickets are filtered by session identity and show the booked price', async t => {
    const f = await fixture(t);
    const headers = await login(f.base);
    const data = await (await fetch(f.base + '/api/tickets', { headers })).json();
    assert.equal(data.length, 1);
    assert.equal(data[0].passengerID, 'P1');
    assert.equal(data[0].price, 150);
});

test('invalid ticket counts never call the booking operation', async t => {
    const f = await fixture(t);
    const headers = await login(f.base);
    for (const count of [0, -1, 1.5, 21, '1', null]) {
        assert.equal((await post(f.base, '/api/book', { numberOfTickets: count }, headers)).status, 400);
    }
    assert.equal(f.calls.some(call => call.rpc), false);
});

test('signup uses one database operation and validates inputs', async t => {
    const f = await fixture(t);
    const body = { username: 'new-rider', password: 'Metro#12', email: 'rider@example.test', passengerID: 'NEW1', name: 'New Rider', contactNumber: '0500000000' };
    const signupResponse = await post(f.base, '/api/passenger_users', body);
    assert.equal(signupResponse.status, 201, await signupResponse.text());
    assert.equal(f.calls.filter(call => call.rpc === 'app_register_passenger').length, 1);
    assert.equal((await post(f.base, '/api/passenger_users', { ...body, username: "x');alert(1)" })).status, 400);
    assert.equal((await fetch(f.base + '/api/passenger_users')).status, 410);
});

test('signup explains password validation failures without writing to the database', async t => {
    const f = await fixture(t);
    const body = { username: 'new-rider', email: 'rider@example.test', passengerID: 'NEW1', name: 'New Rider', contactNumber: '0500000000' };
    const invalidPasswords = [
        ['Metr#12', /at least 8 characters/],
        ['metro#12', /uppercase English letter/],
        ['Metro#ab', /one digit/],
        ['Metro123', /one symbol/],
        ['Metro#12ع', /only English letters/],
        ['Metro #12', /Spaces are not allowed/],
        ['Metro#12' + 'a'.repeat(248), /no more than 255 characters/]
    ];
    for (const [password, reason] of invalidPasswords) {
        const response = await post(f.base, '/api/passenger_users', { ...body, password });
        assert.equal(response.status, 400);
        assert.match((await response.json()).message, reason);
    }
    assert.equal(f.calls.length, 0);
});

test('password change targets the signed-in account and invalidates existing sessions', async t => {
    const f = await fixture(t);
    const headers = await login(f.base);
    const second = await login(f.base);
    const response = await fetch(f.base + '/api/staff/update-password', {
        method: 'PATCH', headers, body: JSON.stringify({ username: 'other', newPassword: 'changed-pass' })
    });
    assert.equal(response.status, 200);
    assert.equal(f.tables.passenger_users[0].password, 'changed-pass');
    assert.equal(f.tables.passenger_users[1].password, 'other-pass');
    assert.equal((await fetch(f.base + '/api/tickets', { headers: second })).status, 401);
});

test('logout and deleted employee accounts cannot reuse sessions', async t => {
    const f = await fixture(t);
    const headers = await login(f.base);
    assert.equal((await post(f.base, '/api/logout', {}, headers)).status, 200);
    assert.equal((await fetch(f.base + '/api/tickets', { headers })).status, 401);
    const worker = await login(f.base, 'worker', 'staff-pass', 'staff_portal');
    const admin = await login(f.base, 'manager', 'admin-pass', 'staff_portal');
    assert.equal((await fetch(f.base + '/api/staff/worker', { method: 'DELETE', headers: admin })).status, 200);
    assert.equal((await fetch(f.base + '/api/tickets', { headers: worker })).status, 401);
});

test('receipt writes are limited to owned pending tickets', async t => {
    const f = await fixture(t);
    const headers = await login(f.base);
    const body = JSON.stringify({ receiptPath: 'data:image/png;base64,aGVsbG8=' });
    assert.equal((await fetch(f.base + '/api/tickets/2/upload', { method: 'PATCH', headers, body })).status, 404);
    assert.equal((await fetch(f.base + '/api/tickets/1/upload', { method: 'PATCH', headers, body })).status, 200);
    const bad = JSON.stringify({ receiptPath: 'data:image/svg+xml;base64,aGVsbG8=' });
    assert.equal((await fetch(f.base + '/api/tickets/1/upload', { method: 'PATCH', headers, body: bad })).status, 400);
});

test('admin staff listings do not expose passwords', async t => {
    const f = await fixture(t);
    const headers = await login(f.base, 'manager', 'admin-pass', 'staff_portal');
    const data = await (await fetch(f.base + '/api/staff', { headers })).json();
    assert.equal(data.length, 2);
    assert.ok(data.every(account => !Object.hasOwn(account, 'password')));
    assert.equal((await fetch(f.base + '/api/staff/manager', { method: 'DELETE', headers })).status, 404);
});

test('login rate limit blocks repeated credential attempts', async t => {
    const f = await fixture(t);
    for (let i = 0; i < 20; i++) assert.equal((await post(f.base, '/api/login', { username: 'rider', password: 'wrong' })).status, 401);
    assert.equal((await post(f.base, '/api/login', { username: 'rider', password: 'wrong' })).status, 429);
});

test('missing database functions produce an actionable failure without success', async t => {
    const f = await fixture(t);
    f.database.rpc = async () => ({ error: { code: 'PGRST202' }, data: null });
    const headers = await login(f.base);
    const response = await post(f.base, '/api/book', { trainID: 'TR-01', numberOfTickets: 1, paymentMethod: 'Cash at Station' }, headers);
    assert.equal(response.status, 503);
    assert.match((await response.json()).message, /002-simple-app.sql/);
});

test('routes with available seats cannot be booked after their departure date or after cancellation', async t => {
    const f = await fixture(t, [
        { trainID: 'TR-OLD', status: 'On Time', departureDate: '2000-01-01', availableSeats: 50 },
        { trainID: 'TR-CANCEL', status: 'Cancelled', departureDate: '2099-01-01', availableSeats: 50 },
        { trainID: 'TR-NEXT', status: 'On Time', departureDate: '2099-01-01', availableSeats: 50 }
    ]);
    const schedule = await (await fetch(f.base + '/api/trains')).json();
    const reasons = schedule.trains.map(train => train.bookingUnavailableReason);
    assert.match(reasons[0], /departure date has passed/);
    assert.match(reasons[1], /cancelled/);
    assert.equal(reasons[2], '');

    const headers = await login(f.base);
    const payload = { numberOfTickets: 1, paymentMethod: 'Cash at Station' };
    for (const [index, trainID] of ['TR-OLD', 'TR-CANCEL'].entries()) {
        const response = await post(f.base, '/api/book', { ...payload, trainID }, headers);
        assert.equal(response.status, 409);
        assert.equal((await response.json()).message, reasons[index]);
    }
    assert.equal(f.calls.filter(call => call.rpc === 'app_book').length, 0);
    assert.equal((await post(f.base, '/api/book', { ...payload, trainID: 'TR-NEXT' }, headers)).status, 200);
    assert.equal(f.calls.filter(call => call.rpc === 'app_book').length, 1);
});

test('only administrators can add routes with a schedule or delete routes without ticket history', async t => {
    const f = await fixture(t);
    f.database.rpc = async (name, args) => {
        assert.equal(name, 'app_delete_train');
        if (args.p_train_id === 'TR-01') return { error: { code: '23503' } };
        return { data: f.tables.trains.some(train => train.trainID === args.p_train_id), error: null };
    };
    const admin = await login(f.base, 'manager', 'admin-pass', 'staff_portal');
    const passenger = await login(f.base);
    const route = { departureStation: 'Riyadh', arrivalStation: 'Dammam', price: 150,
        departureDate: '2099-03-01', departureTime: '14:30', totalCapacity: 25 };
    const remove = (trainID, headers) => fetch(f.base + '/api/trains/' + trainID, { method: 'DELETE', headers });
    assert.equal((await post(f.base, '/api/trains', route, passenger)).status, 403);
    assert.equal((await remove('TR-01', passenger)).status, 403);
    assert.equal((await post(f.base, '/api/trains', { ...route, departureDate: '2000-01-01' }, admin)).status, 400);
    assert.equal((await post(f.base, '/api/trains', route, admin)).status, 201);
    const train = f.tables.trains.at(-1);
    assert.equal(train.departureDate, route.departureDate);
    assert.equal(train.departuretime, route.departureTime);
    assert.equal(train.availableSeats, route.totalCapacity);
    assert.equal((await remove(train.trainID, admin)).status, 200);
    assert.equal((await remove('TR-01', admin)).status, 409);
    assert.equal((await remove('TR-MISSING', admin)).status, 404);
});

test('only administrators can update route dates together with the selected daily setting', async t => {
    const f = await fixture(t);
    f.database.rpc = async (name, args) => {
        f.calls.push({ rpc: name, args });
        return { data: { updated: 8, skipped: 2 }, error: null };
    };
    const admin = await login(f.base, 'manager', 'admin-pass', 'staff_portal');
    const passenger = await login(f.base);
    const path = '/api/trains/reschedule';
    const departureDate = '2099-03-01';
    assert.equal((await post(f.base, path, { departureDate }, passenger)).status, 403);
    assert.equal((await post(f.base, path, { departureDate: '2000-01-01', repeatDaily: true }, admin)).status, 400);
    for (const repeatDaily of [true, false, null]) {
        const response = await post(f.base, path, { departureDate, repeatDaily }, admin);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { updated: 8, skipped: 2 });
    }
    assert.deepEqual(f.calls.filter(call => call.rpc), [true, false, null].map(p_repeat_daily => ({
        rpc: 'app_shift_train_dates', args: { p_date: departureDate, p_repeat_daily }
    })));
});
