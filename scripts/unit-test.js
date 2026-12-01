/**
 * Unit checks that need no database (npm run test:unit):
 *   - analytics chart builders (days, meals, occupancy, heat map, SOS response)
 *   - CSV export (quoting, formula-injection guard)
 *   - live updates: real Socket.IO server and clients, rooms per role
 *   - shared input rules (utils/validate.js)
 *   - safest route: min-heap, Dijkstra, A*, crowd and closure rules
 */
const assert = require('node:assert/strict');
const http = require('http');
const { io: connect } = require('socket.io-client');
const a = require('../modules/analytics/analytics.service');
const realtime = require('../utils/realtime');
const v = require('../utils/validate');
const { istDateTime, istDate } = require('../utils/time');
const MinHeap = require('../utils/minHeap');
const pf = require('../modules/route/pathfinding');
const rs = require('../modules/route/route.service');
const { NODES, LANES, SEED_STATUS } = require('../modules/route/network.nashik');

let failed = 0;
let passed = 0;
const check = async (name, fn) => {
    try {
        await fn();
        passed++;
        console.log(`PASS  ${name}`);
    } catch (err) {
        failed++;
        console.log(`FAIL  ${name}\n      ${err.message.split('\n').join('\n      ')}`);
    }
};
const at = (day, hhmm) => istDateTime(day, hhmm);

(async () => {
    // ---------------------------------------------------------------- analytics
    const days = a.lastDays(3, '2026-10-17');
    await check('lastDays gives the last N IST dates, oldest first', () => assert.deepEqual(days, ['2026-10-15', '2026-10-16', '2026-10-17']));
    await check('lastDays crosses a month boundary', () => assert.deepEqual(a.lastDays(3, '2026-11-01'), ['2026-10-30', '2026-10-31', '2026-11-01']));

    const issued = [
        { type: 'LODGING', status: 'ACTIVE', createdAt: at('2026-10-15', '10:00') },
        { type: 'LODGING', status: 'CANCELLED', createdAt: at('2026-10-15', '11:00') },
        { type: 'MEAL', status: 'REDEEMED', createdAt: at('2026-10-16', '08:00') },
        { type: 'PUBLIC', status: 'ACTIVE', createdAt: at('2026-10-17', '09:00') },
        { type: 'CORPORATE', status: 'ACTIVE', createdAt: at('2026-10-17', '09:30') },
        { type: 'TRANSIT', status: 'ACTIVE', createdAt: at('2026-10-14', '09:30') }, // outside the window
    ];
    const redeemed = [
        { type: 'MEAL', redeemedAt: at('2026-10-16', '13:05'), details: { meal: 'LUNCH', people: 4 } },
        { type: 'MEAL', redeemedAt: at('2026-10-16', '08:10'), details: { meal: 'BREAKFAST' } },
        { type: 'LODGING', redeemedAt: at('2026-10-17', '23:30') },
        { type: 'MEAL', redeemedAt: at('2026-10-17', '00:15'), details: { meal: 'DINNER', people: 2 } },
    ];
    const orders = [
        { total: 300, refunded: 100, payment: { paidAt: at('2026-10-16', '12:00') } },
        { total: 99, payment: { paidAt: at('2026-10-17', '18:00') } },
    ];
    const sos = [
        { type: 'MEDICAL', status: 'RESOLVED', createdAt: at('2026-10-15', '10:00'), acknowledgedAt: at('2026-10-15', '10:04'), resolvedAt: at('2026-10-15', '10:30') },
        { type: 'LOST', status: 'OPEN', createdAt: at('2026-10-17', '07:00') },
        { type: 'MEDICAL', status: 'RESOLVED', createdAt: at('2026-10-17', '09:00'), resolvedAt: at('2026-10-17', '09:10') },
    ];
    const daily = a.buildDaily({ days, issued, redeemed, orders, sos });
    await check('Daily rows: one per day, cancelled and out-of-window passes ignored', () => {
        assert.equal(daily.length, 3);
        assert.deepEqual(daily.map((d) => d.lodging), [1, 0, 0]);
        assert.deepEqual(daily.map((d) => d.meals), [0, 1, 0]);
        assert.deepEqual(daily.map((d) => d.tickets), [0, 0, 2]);
        assert.deepEqual(daily.map((d) => d.transit), [0, 0, 0]);
    });
    await check('Daily scans use the IST date (00:15 and 23:30 IST fall on the 17th)', () => assert.deepEqual(daily.map((d) => d.scans), [0, 2, 2]));
    await check('Daily revenue subtracts refunds', () => assert.deepEqual(daily.map((d) => d.revenue), [0, 200, 99]));
    await check('Daily SOS counts', () => assert.deepEqual(daily.map((d) => d.sos), [1, 0, 2]));

    const meals = a.buildMeals({ days, redeemed });
    await check('Meals served count every person on a family token', () => {
        assert.equal(meals[1].LUNCH, 4);
        assert.equal(meals[1].BREAKFAST, 1);
        assert.equal(meals[2].DINNER, 2);
        assert.equal(meals[0].LUNCH, 0);
    });

    const occ = a.buildOccupancy([
        { sector: 'S1', totalBeds: 100, availableBeds: 25 },
        { sector: 'S1', totalBeds: 100, availableBeds: 75 },
        { sector: 'S2', totalBeds: 50, availableBeds: 0 },
        { sector: 'S3', totalBeds: 0, availableBeds: 0 },
    ]);
    await check('Occupancy groups by sector and sorts fullest first; empty sector is 0%', () => {
        assert.deepEqual(occ.map((o) => [o.name, o.camps, o.totalBeds, o.booked, o.occupancyPct]), [
            ['S2', 1, 50, 50, 100],
            ['S1', 2, 200, 100, 50],
            ['S3', 1, 0, 0, 0],
        ]);
    });

    const heat = a.buildHeatmap([{ redeemedAt: at('2026-10-19', '13:30') }, { redeemedAt: at('2026-10-19', '13:59') }, { redeemedAt: at('2026-10-18', '00:00') }]);
    await check('Heat map: Monday 13:00 IST has 2 scans, Sunday 00:00 has 1', () => {
        assert.equal(heat.days[0], 'Mon');
        assert.equal(heat.grid[0][13], 2);
        assert.equal(heat.grid[6][0], 1);
        assert.equal(heat.grid.flat().reduce((s, x) => s + x, 0), 3);
    });

    const s = a.buildSos(sos);
    await check('SOS: average first response 7 min (4 and 10), average resolve 20 min (30 and 10)', () => {
        assert.equal(s.total, 3);
        assert.equal(s.open, 1);
        assert.equal(s.avgResponseMin, 7);
        assert.equal(s.avgResolveMin, 20);
        assert.deepEqual(s.byType[0], { type: 'MEDICAL', count: 2 });
    });
    await check('SOS with no responses gives null averages, not NaN', () => {
        const e = a.buildSos([{ status: 'OPEN', createdAt: new Date() }]);
        assert.equal(e.avgResponseMin, null);
        assert.equal(e.avgResolveMin, null);
    });

    await check('CSV quotes commas and quotes, and neutralises spreadsheet formulas', () => {
        const csv = a.toCsv(['Name', 'Note'], [['Tent, A', 'He said "hi"'], ['=HYPERLINK("x")', '-5']]);
        assert.equal(csv, 'Name,Note\n"Tent, A","He said ""hi"""\n"\'=HYPERLINK(""x"")",\'-5\n');
    });
    await check('CSV daily report has a header and one row per day', () => {
        const csv = a.REPORTS.daily({ daily });
        const lines = csv.trim().split('\n');
        assert.equal(lines.length, 4);
        assert.match(lines[0], /^Date,Bed bookings/);
        assert.equal(lines[3], '2026-10-17,0,0,0,2,2,99,2');
    });

    // ---------------------------------------------------------------- simulated demo history
    {
        const mongoose = require('mongoose');
        const { buildHistory, prepareHistory } = require('./demo-history');
        const models = {
            User: require('../modules/auth/user.model'),
            Pass: require('../modules/pass/pass.model').Pass,
            Order: require('../modules/order/order.model'),
            SosIncident: require('../modules/sos/sos.model'),
        };
        const id = () => new mongoose.Types.ObjectId();
        const now = istDateTime('2026-10-18', '16:40');
        const ctx = {
            event: { _id: id() },
            lodgings: [{ _id: id(), providerId: id(), name: 'Ramkund Dharamshala', sector: 'S1', pricePerNight: 100 }, { _id: id(), providerId: id(), name: 'Tapovan Camp', sector: 'S2', pricePerNight: 0 }],
            centers: [{ _id: id(), providerId: id(), name: 'Godavari Langar', sector: 'S1' }],
            routes: [{ _id: id(), name: 'F4', origin: 'A', destination: 'B', fare: 10 }, { _id: id(), name: 'S1', origin: 'C', destination: 'D', fare: 0 }],
            volunteer: { _id: id() },
            passwordHash: '$2a$10$abcdefghijklmnopqrstuuJ8pJ0Gqv8m3bP8Qe2s1y3Qh5bVQ1G2a',
        };
        const h = buildHistory(ctx, { days: 14, now });
        let prepared;
        await check('Demo history: every document passes the real schema validation', async () => {
            prepared = await prepareHistory(models, h);
            console.log(`      (${h.users.length} demo pilgrims, ${h.passes.length} passes, ${h.orders.length} paid orders, ${h.sos.length} SOS alerts)`);
            assert.ok(h.passes.length > 2000, `only ${h.passes.length} passes`);
            assert.ok(h.orders.length > 50 && h.sos.length > 10 && h.users.length === 60);
        });
        await check('Demo history: same seed gives the same history (reproducible)', () => {
            const again = buildHistory(ctx, { days: 14, now });
            assert.equal(again.passes.length, h.passes.length);
            assert.equal(again.passes[100].details.kitchen ?? again.passes[100].title, h.passes[100].details.kitchen ?? h.passes[100].title);
        });
        await check('Demo history: nothing happens in the future, everything is inside the 14 days', () => {
            const first = istDateTime(a.lastDays(14, '2026-10-18')[0], '00:00').getTime() - 864e5; // bookings may be made the day before
            for (const p of h.passes) {
                assert.ok(p.createdAt <= now, 'created in the future');
                if (p.status === 'ACTIVE') {
                    // today's bookings for tomorrow's check-in: not used yet
                    assert.equal(p.type, 'LODGING');
                    assert.ok(p.validFrom > now && !p.redeemedAt);
                    continue;
                }
                assert.ok(p.redeemedAt <= now && p.createdAt <= p.redeemedAt, 'pass times');
                assert.ok(p.redeemedAt.getTime() >= first);
            }
            for (const o of h.orders) assert.ok(o.payment.paidAt <= now, 'paid in the future');
            for (const s of h.sos) assert.ok(s.createdAt < s.acknowledgedAt && s.acknowledgedAt < s.resolvedAt && s.resolvedAt <= new Date(now.getTime() + 3600e3));
        });
        await check('Demo history: demo pilgrims are clearly labelled (70000000xx, "Demo Pilgrim")', () => {
            assert.ok(h.users.every((u) => /^70000000\d\d$/.test(u.phone) && u.name.startsWith('Demo Pilgrim')));
            assert.ok(h.passes.every((p) => p.details.demo === true));
        });
        await check('Demo history feeds every chart: 14 non-empty days, meals by type, revenue, heat map', () => {
            const days14 = a.lastDays(14, '2026-10-18');
            const passes = prepared.find(([M]) => M.modelName === 'Pass')[1];
            const dailyH = a.buildDaily({ days: days14, issued: passes, redeemed: passes, orders: h.orders, sos: h.sos });
            assert.ok(dailyH.every((d) => d.scans > 0), 'a day without scans');
            assert.ok(dailyH.slice(0, -1).every((d) => d.revenue > 0), 'a past day without revenue');
            assert.ok(dailyH[13].lodging > 0, 'no bed bookings today (for tomorrow)');
            const mealsH = a.buildMeals({ days: days14, redeemed: passes });
            assert.ok(mealsH.slice(0, -1).every((d) => d.BREAKFAST && d.LUNCH && d.DINNER));
            assert.ok(mealsH[13].DINNER === 0, 'dinner at 16:40 today has not happened yet');
            const busiest = a.buildHeatmap(passes).grid.flat().reduce((m, x) => Math.max(m, x), 0);
            assert.ok(busiest > 20);
        });
    }

    // ---------------------------------------------------------------- live updates
    const server = http.createServer();
    const USERS = {
        authority: { id: 'a1', role: 'AUTHORITY' },
        ngo: { id: 'n1', role: 'NGO_ADMIN', providerId: 'p1' },
        otherNgo: { id: 'n2', role: 'NGO_ADMIN', providerId: 'p2' },
        pilgrim: { id: 'u1', role: 'USER' },
        volunteer: { id: 'v1', role: 'VOLUNTEER' },
    };
    realtime.init(server, { origins: ['*'], authenticate: async (token) => { if (!USERS[token]) throw new Error('bad'); return USERS[token]; } });
    await new Promise((r) => server.listen(0, r));
    const url = `http://localhost:${server.address().port}`;
    const open = (token) => new Promise((resolve, reject) => {
        const c = connect(url, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false });
        c.on('connect', () => resolve(c));
        c.on('connect_error', reject);
    });
    const clients = {
        visitor: await open(null),
        authority: await open('authority'),
        ngo: await open('ngo'),
        otherNgo: await open('otherNgo'),
        pilgrim: await open('pilgrim'),
        volunteer: await open('volunteer'),
    };
    const listen = (event) => {
        const got = {};
        for (const [k, c] of Object.entries(clients)) {
            got[k] = [];
            c.on(event, (p) => got[k].push(p));
        }
        return got;
    };
    const settle = () => new Promise((r) => setTimeout(r, 150));

    await check('A bad token is refused at connection time', async () => {
        await assert.rejects(open('nope'), /Session expired/);
    });

    const sosGot = listen('sos');
    realtime.notify(['control', 'volunteers'], 'sos', { action: 'raised', id: 'x' });
    await settle();
    await check('SOS alert reaches the control room and volunteers only', () => {
        assert.equal(sosGot.authority.length, 1);
        assert.equal(sosGot.volunteer.length, 1);
        for (const k of ['visitor', 'ngo', 'otherNgo', 'pilgrim']) assert.equal(sosGot[k].length, 0, k);
        assert.equal(sosGot.authority[0].action, 'raised');
        assert.ok(sosGot.authority[0].at > 0);
    });

    const bedsGot = listen('beds');
    realtime.notify(['public', 'control', 'provider:p1'], 'beds', { lodgingId: 'L1' });
    await settle();
    await check('Bed change reaches everyone once (rooms are not double-counted)', () => {
        for (const k of Object.keys(clients)) assert.equal(bedsGot[k].length, 1, k);
    });

    const scanGot = listen('scan');
    realtime.notify(['control', 'provider:p1'], 'scan', { type: 'MEAL' });
    await settle();
    await check("A scan at NGO p1's kitchen is not sent to another NGO or to pilgrims", () => {
        assert.equal(scanGot.ngo.length, 1);
        assert.equal(scanGot.authority.length, 1);
        assert.equal(scanGot.otherNgo.length, 0);
        assert.equal(scanGot.pilgrim.length, 0);
        assert.equal(scanGot.visitor.length, 0);
    });

    const mine = listen('sos');
    realtime.notify(['user:u1'], 'sos', { action: 'updated', status: 'ACKNOWLEDGED' });
    await settle();
    await check("A pilgrim gets updates on their own SOS only", () => {
        assert.equal(mine.pilgrim.length, 1);
        assert.equal(mine.authority.length, 0);
    });

    const watchId = 'a'.repeat(24);
    clients.authority.emit('watch:lodging', watchId);
    clients.pilgrim.emit('watch:lodging', watchId);
    await settle();
    const mapGot = listen('beds');
    realtime.notify([`lodging:${watchId}`], 'beds', { lodgingId: watchId });
    await settle();
    await check('Only staff allowed to view inventory can follow a tent map', () => {
        assert.equal(mapGot.authority.length, 1);
        assert.equal(mapGot.pilgrim.length, 0);
    });

    await check('notify() is a no-op when the socket server is not running', async () => {
        Object.values(clients).forEach((c) => c.close());
        await realtime.close();
        realtime.notify('control', 'sos', {}); // must not throw
        server.close();
    });

    // ---------------------------------------------------------------- input rules (spot checks)
    await check('Validation: whole numbers, names, PIN codes, mobiles', () => {
        assert.throws(() => v.int('1e5', 'Capacity', { min: 1, max: 100000 }), /whole number/);
        assert.equal(v.int('250', 'Capacity', { min: 1, max: 100000 }), 250);
        assert.throws(() => v.text('Ram3sh', 'Name', 'personName'), /letters/);
        assert.equal(v.text('  Lata   Patil ', 'Name', 'personName'), 'Lata Patil');
        assert.throws(() => v.pincode('022001'), /cannot start with 0/);
        assert.deepEqual(v.mobile('44', '7700 900123', 'Contact'), { countryCode: '44', phone: '7700900123' });
        assert.throws(() => v.mobile('91', '5876543210', 'Contact'), /start with 6, 7, 8 or 9/);
    });

    // ---------------------------------------------------------------- junk text (utils/textQuality.js)
    const cases = require('./text-quality-cases.json');
    for (const [profile, list] of Object.entries(cases.ok)) {
        await check(`Junk filter accepts real ${profile} text (${list.length} samples, incl. Hindi/Marathi)`, () => {
            const wrong = list.map((s) => [s, v.textQualityError(s, 'Field', profile)]).filter(([, e]) => e);
            assert.deepEqual(wrong, []);
        });
    }
    for (const [profile, list] of Object.entries(cases.bad)) {
        await check(`Junk filter rejects ${profile} junk (${list.length} samples)`, () => {
            assert.deepEqual(list.filter((s) => !v.textQualityError(s, 'Field', profile)), []);
        });
    }
    await check('Validation: text() trims, rejects blank and junk with a reason, keeps limits', () => {
        assert.equal(v.text('  Ramkund Ghat  ', 'Venue', 'venue'), 'Ramkund Ghat');
        assert.throws(() => v.text('   ', 'Title', 'title', { required: true }), /Title is required/);
        assert.equal(v.text(' \n ', 'Notes', 'longText'), undefined);
        assert.throws(() => v.text('WWWWWWWWW', 'Full name', 'personName'), /Full name repeats "W" too many times/);
        assert.throws(() => v.text('qwerty', 'Organisation name', 'orgName'), /keys pressed in a row/);
        assert.throws(() => v.text('fun fun fun', 'Title', 'title'), /repeats the word "fun"/);
        assert.throws(() => v.text('a'.repeat(121), 'Note', 'shortText'), /at most 120 characters/);
        assert.equal(v.text('श्रद्धा कुलकर्णी', 'Full name', 'personName'), 'श्रद्धा कुलकर्णी');
        assert.equal(v.text('मुलगा हरवला आहे, लाल शर्ट', 'Description', 'longText'), 'मुलगा हरवला आहे, लाल शर्ट');
        assert.throws(() => v.rejectionReason('WWWWWWW', 'the volunteer'), /Reason repeats/);
        assert.throws(() => v.rejectionReason(' no ', 'the volunteer'), /Give a reason for rejecting: the volunteer sees it/);
        assert.equal(v.rejectionReason('ID photo is blurred', 'the volunteer'), 'ID photo is blurred');
        assert.equal(v.textQualityError('HELPPPPPP near gate 2', 'Message', 'lenient'), '');
        // found by the ECC review: multi-line text, phone numbers and dates in notes, chants, short address parts
        assert.equal(v.text('Gate 2 closed.\r\nUse gate 4.', 'Message', 'message', { required: true }), 'Gate 2 closed.\nUse gate 4.');
        assert.throws(() => v.text('bad\u0007bell', 'Message', 'message'), /hidden control character/);
        assert.equal(v.text('Mob +91 98220 12345, free after 6 pm', 'Note', 'longText'), 'Mob +91 98220 12345, free after 6 pm');
        assert.equal(v.text('Radhe Radhe Radhe Radhe', 'Note', 'longText'), 'Radhe Radhe Radhe Radhe');
        assert.equal(v.text('A-12/3', 'Street / landmark', { min: 2, max: 200, kind: 'place' }), 'A-12/3');
        assert.throws(() => v.text({ toString: 'x' }, 'Note', 'shortText'), /must be text/);
        assert.equal(v.text('ज़ाकिर', 'Name', 'personName'), 'ज़ाकिर'.normalize('NFC'));
    });

    // ---------------------------------------------------------------- safest route (DSA)
    await check('Min-heap pops in priority order (1,000 random items)', () => {
        const h = new MinHeap();
        const xs = Array.from({ length: 1000 }, () => Math.floor(Math.random() * 10000));
        xs.forEach((x) => h.push(x, x));
        const out = [];
        while (!h.isEmpty()) out.push(h.pop().priority);
        assert.deepEqual(out, [...xs].sort((p, q) => p - q));
        assert.equal(h.pop(), undefined);
    });

    // Small textbook graph: A-B 4, A-C 1, C-B 2, B-D 1, C-D 5  -> best A-C-B-D = 4
    const toy = (() => {
        const nodes = ['A', 'B', 'C', 'D'].map((id, i) => ({ id, lat: 20, lng: 73 + i * 1e-9 }));
        const edges = [['ab', 'A', 'B', 4], ['ac', 'A', 'C', 1], ['cb', 'C', 'B', 2], ['bd', 'B', 'D', 1], ['cd', 'C', 'D', 5]].map(([id, a, b, w]) => ({ id, a, b, lengthM: w }));
        return { nodes, edges, adj: pf.buildAdjacency(nodes, edges) };
    })();
    await check('Dijkstra finds the cheapest path, not the fewest hops', () => {
        const r = pf.dijkstra(toy, 'A', 'D', (e) => e.lengthM);
        assert.equal(r.cost, 4);
        assert.deepEqual(r.nodes, ['A', 'C', 'B', 'D']);
    });
    await check('A closed lane (Infinity) is never used; no path gives found = false', () => {
        const r = pf.dijkstra(toy, 'A', 'D', (e) => (e.id === 'bd' ? Infinity : e.lengthM));
        assert.deepEqual(r.nodes, ['A', 'C', 'D']);
        const none = pf.dijkstra(toy, 'A', 'D', (e) => (['bd', 'cd'].includes(e.id) ? Infinity : e.lengthM));
        assert.equal(none.found, false);
    });
    await check('Network data: every lane joins known junctions, graph is connected', () => {
        const ids = new Set(NODES.map((n) => n.id));
        LANES.forEach(([id, a, b]) => assert.ok(ids.has(a) && ids.has(b), id));
        assert.equal(new Set(LANES.map((l) => l[0])).size, LANES.length, 'lane ids are unique');
        const r = pf.dijkstra(rs.GRAPH, 'ramkund', 'kapila', (e) => e.lengthM);
        assert.ok(r.found);
        for (const n of NODES) assert.ok(pf.dijkstra(rs.GRAPH, n.id, 'ramkund', (e) => e.lengthM).found, `${n.id} can reach Ramkund`);
    });
    await check('A* gives the same cost as Dijkstra for every start and ghat, checking no more junctions', () => {
        const cond = rs.laneConditions({ manual: new Map(SEED_STATUS.map((x) => [x.laneId, x])) });
        let fewer = 0;
        for (const from of NODES) {
            for (const to of NODES.filter((n) => n.type === 'GHAT' && n.id !== from.id)) {
                const p = rs.planOn(cond, from.id, to.id);
                assert.ok(p.algorithms.sameCost, `${from.id} -> ${to.id}`);
                assert.ok(p.algorithms.astar.visited <= p.algorithms.dijkstra.visited, `${from.id} -> ${to.id}`);
                if (p.algorithms.astar.visited < p.algorithms.dijkstra.visited) fewer++;
            }
        }
        assert.ok(fewer > 20, `A* was faster on ${fewer} routes`);
    });
    await check('Safest route avoids the crowded procession route; shortest goes through it', () => {
        const cond = rs.laneConditions({ manual: new Map(SEED_STATUS.map((x) => [x.laneId, x])) });
        const p = rs.planOn(cond, 'tent-city-a', 'ramkund');
        assert.ok(p.shortest.lanes.some((l) => l.id === 'procession-route'));
        assert.ok(!p.safest.lanes.some((l) => l.id === 'procession-route'));
        assert.equal(p.same, false);
        assert.deepEqual(p.avoided.map((l) => l.id), ['procession-route']);
        assert.ok(p.safest.distanceM > p.shortest.distanceM && p.safest.minutes < p.shortest.minutes, 'a little longer but quicker on foot');
    });
    await check('Closing a lane re-routes both shortest and safest', () => {
        const cond = rs.laneConditions({ manual: new Map([['ramkund-gate-lane', { status: 'CLOSED' }], ['procession-route', { status: 'CLOSED' }]]) });
        const p = rs.planOn(cond, 'tent-city-a', 'ramkund');
        for (const r of [p.shortest, p.safest]) assert.ok(!r.lanes.some((l) => ['ramkund-gate-lane', 'procession-route'].includes(l.id)));
    });
    await check('Unreachable ghat is reported, not crashed', () => {
        const cond = rs.laneConditions({ manual: new Map([['holkar-bridge', { status: 'CLOSED' }]]) });
        const p = rs.planOn(cond, 'raviwar-karanja', 'ramkund');
        assert.equal(p.reachable, false);
        assert.equal(p.safest, null);
    });
    await check('Crowd SOS near a lane makes it crowded; far away does nothing', () => {
        const near = rs.laneConditions({ sos: [{ type: 'CROWD', location: { lat: 20.0063, lng: 73.7908 } }] });
        assert.equal(near.get('langar-lane').status, 'CROWDED');
        assert.match(near.get('langar-lane').reasons.join(), /Crowd SOS/);
        const far = rs.laneConditions({ sos: [{ type: 'CROWD', location: { lat: 19.95, lng: 73.84 } }] });
        assert.ok([...far.values()].every((c) => c.status === 'NORMAL'));
        const medical = rs.laneConditions({ sos: [{ type: 'MEDICAL', location: { lat: 20.0063, lng: 73.7908 } }] });
        assert.notEqual(medical.get('langar-lane').status, 'CROWDED');
    });
    await check('Many check-ins at a camp make its lanes busy, then crowded', () => {
        const busy = rs.laneConditions({ scans: new Map([['Godavari Langar', 20]]) });
        assert.equal(busy.get('langar-lane').status, 'BUSY');
        const crowded = rs.laneConditions({ scans: new Map([['Godavari Langar', 60]]) });
        assert.equal(crowded.get('sardar-langar').status, 'CROWDED');
        assert.equal(crowded.get('ramkund-steps').status, 'NORMAL');
    });
    await check('Auto signals never re-open a closed lane; distance to lane is right', () => {
        const c = rs.laneConditions({ manual: new Map([['langar-lane', { status: 'CLOSED' }]]), sos: [{ type: 'CROWD', location: { lat: 20.0066, lng: 73.791 } }] });
        assert.equal(c.get('langar-lane').status, 'CLOSED');
        const a = { lat: 20, lng: 73 };
        const b = { lat: 20, lng: 73.001 };
        assert.ok(Math.abs(rs.distanceToLane({ lat: 20.0009, lng: 73.0005 }, a, b) - 100) < 1);
        assert.ok(rs.distanceToLane(a, a, b) < 0.001);
        assert.equal(rs.nearestNode({ lat: 20.006, lng: 73.7898 }).node.id, 'ramkund');
    });

    await check('Check-ins are linked to map junctions by id (names still work for older passes)', () => {
        assert.equal(rs.laneConditions({ scans: new Map([['godavari-langar', 20]]) }).get('langar-lane').status, 'BUSY');
        assert.equal(rs.laneConditions({ scans: new Map([['Godavari Langar', 20]]) }).get('langar-lane').status, 'BUSY');
    });
    await check('One unconfirmed SOS cannot steer routes; two people or staff confirmation can', () => {
        const here = { lat: 20.0063, lng: 73.7908 };
        assert.equal(rs.trustedSos([{ type: 'CROWD', status: 'OPEN', userId: 'u1', location: here }]).length, 0);
        assert.equal(rs.trustedSos([{ type: 'CROWD', status: 'OPEN', userId: 'u1', location: here }, { type: 'CROWD', status: 'OPEN', userId: 'u1', location: here }]).length, 0);
        assert.equal(rs.trustedSos([{ type: 'CROWD', status: 'OPEN', userId: 'u1', location: here }, { type: 'CROWD', status: 'OPEN', userId: 'u2', location: { lat: 20.0064, lng: 73.7909 } }]).length, 2);
        assert.equal(rs.trustedSos([{ type: 'CROWD', status: 'ACKNOWLEDGED', userId: 'u1', location: here }]).length, 1);
    });
    await check('Load-aware routing spreads 120 pilgrims over several routes; A* still equals Dijkstra', () => {
        const cond = rs.laneConditions({ manual: new Map(SEED_STATUS.map((x) => [x.laneId, x])) });
        const load = new Map();
        const routes = new Set();
        for (let i = 0; i < 120; i++) {
            const p = rs.planOn(cond, 'tent-city-a', 'ramkund', { load });
            assert.ok(p.algorithms.sameCost, `A* and Dijkstra disagree at plan ${i}`);
            routes.add(p.safest.nodes.join('>'));
            for (const l of p.safest.lanes) load.set(l.id, (load.get(l.id) || 0) + 1);
        }
        assert.ok(routes.size > 1, 'everyone was sent the same way');
        console.log(`      (120 plans used ${routes.size} different routes)`);
    });
    await check('Recent plans are forgotten after 15 minutes', async () => {
        await rs.resetLoad();
        const now = Date.now();
        await rs.recordPlan(['a', 'b'], now - 20 * 60000);
        await rs.recordPlan(['a'], now);
        const l = await rs.laneLoad(now);
        assert.equal(l.get('a'), 1);
        assert.ok(!l.has('b'));
        await rs.resetLoad();
    });

    await check('Live personal QR: right now OK, a 90-second-old screenshot or an old key refused', () => {
        process.env.QR_SECRET = process.env.QR_SECRET || 'unit-test-secret';
        const t = require('../utils/passToken');
        const uid = '6650a1b2c3d4e5f6a7b8c9d0';
        const w = t.currentWindow();
        const qr = `CGL.${uid}.${w}.${t.liveCode(t.liveKey(uid, 'n1'), w)}`;
        const p = t.parseLive(qr);
        assert.equal(t.checkLive(p, 'n1'), 'OK');
        assert.equal(t.checkLive(p, 'n1', Date.now() + 90000), 'EXPIRED');
        assert.equal(t.checkLive(p, 'n2'), 'FAKE');
        assert.ok(t.isUserQr(qr) && t.isLiveQr(qr) && !t.isLiveQr(t.encodeUser(uid, 'n1')));
    });

    await check('QR as a web link: the scanner reads the code inside /v/<code>; bare codes still work', () => {
        process.env.QR_SECRET = process.env.QR_SECRET || 'unit-test-secret';
        const t = require('../utils/passToken');
        const pass = { _id: '6650a1b2c3d4e5f6a7b8c9d0', nonce: 'n-1' };
        const code = t.encode(pass);
        for (const s of [code, `https://crowdgridevents.vercel.app/v/${code}`, `https://x.app/v/${encodeURIComponent(code)}?a=1#b`]) {
            assert.deepEqual(t.decode(t.fromScan(s)), { passId: pass._id, nonce: 'n-1' });
        }
        assert.equal(t.decode(t.fromScan(`https://x.app/v/${code.slice(0, -1)}A`)), null);
    });

    await check('Impossible dates are refused (31 Feb, 31 Apr, month 13), real ones accepted', () => {
        const { isDateString } = require('../utils/time');
        for (const bad of ['2026-02-31', '2026-04-31', '2026-13-05', '2026-00-10', '2027-02-29']) assert.equal(isDateString(bad), false, bad);
        for (const ok of ['2026-11-12', '2028-02-29', '2026-12-31']) assert.equal(isDateString(ok), true, ok);
    });

    await check('On Render the server trusts one proxy hop (own rate limit per pilgrim); elsewhere it trusts none', () => {
        // server.js refuses to load without its secrets; placeholders are enough (it does not connect or listen when required)
        const placeholders = { MONGO_URI: 'mongodb://127.0.0.1:1/unit_test', JWT_SECRET: 'unit-test-only', QR_SECRET: 'unit-test-only', RENDER: 'true' };
        const missing = Object.keys(placeholders).filter((k) => !process.env[k]);
        for (const k of missing) process.env[k] = placeholders[k];
        try {
            delete process.env.TRUST_PROXY_HOPS;
            const app = require('../server');
            assert.equal(app.get('trust proxy'), 1);
            // the same code off Render: trusts nothing
            delete require.cache[require.resolve('../server')];
            delete process.env.RENDER;
            assert.equal(require('../server').get('trust proxy'), 0);
        } finally {
            for (const k of missing) delete process.env[k];
            delete require.cache[require.resolve('../server')];
        }
    });

    await check('A broken JSON body gets a 400, an oversized one a 413 (not a server error)', () => {
        const { errorHandler } = require('../middleware/errors');
        const res = () => ({ code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
        const r1 = res();
        errorHandler(Object.assign(new SyntaxError('Unexpected token'), { type: 'entity.parse.failed', status: 400, expose: true }), { method: 'POST', originalUrl: '/api/x' }, r1, () => {});
        assert.equal(r1.code, 400);
        const r2 = res();
        errorHandler(Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413, expose: true }), { method: 'POST', originalUrl: '/api/x' }, r2, () => {});
        assert.equal(r2.code, 413);
    });

    await check('Health check: connected and answering is ok; down or silent database is reported', async () => {
        const h = require('../utils/health');
        const fake = (readyState, ping) => ({ readyState, db: { admin: () => ({ command: ping }) } });
        const up = await h.check(fake(1, async () => ({ ok: 1 })));
        assert.ok(up.ok && up.body.status === 'ok' && typeof up.body.database.pingMs === 'number');
        const down = await h.check(fake(0));
        assert.ok(!down.ok && down.body.database.state === 'disconnected');
        const broken = await h.check(fake(1, async () => { throw new Error('connection reset'); }));
        assert.ok(!broken.ok && broken.body.database.state === 'not answering' && /reset/.test(broken.body.database.error));
    });

    await check('Bookings are limited to the days of the event (and never a day that has passed)', () => {
        const ew = require('../utils/eventWindow');
        const { addDays } = require('../utils/time');
        const t = istDate();
        const at = (d) => new Date(`${d}T06:00:00+05:30`);
        const later = { kind: 'YATRA', startDate: at(addDays(t, 30)), endDate: at(addDays(t, 40)), status: 'ACTIVE' };
        const w = ew.windowOf(later);
        assert.ok(w.prebooking && w.first === addDays(t, 30) && w.end === addDays(t, 40));
        assert.equal(ew.assertDay(later, addDays(t, 35)), addDays(t, 35));
        assert.throws(() => ew.assertDay(later, addDays(t, 29)), /day of the yatra/);
        assert.throws(() => ew.assertDay(later, addDays(t, 41)), /day of the yatra/);
        assert.throws(() => ew.assertDay(later, '2027-02-30'), /valid date/);
        const running = { kind: 'YATRA', startDate: at(addDays(t, -3)), endDate: at(addDays(t, 3)), status: 'ACTIVE' };
        assert.ok(!ew.windowOf(running).prebooking && ew.windowOf(running).first === t);
        assert.throws(() => ew.assertDay(running, addDays(t, -1)), /passed/);
        assert.equal(ew.assertDay(running, addDays(t, -1), { allowPast: true }), addDays(t, -1));
        assert.throws(() => ew.assertOpen({ ...running, status: 'ARCHIVED' }), /closed/);
        assert.throws(() => ew.assertOpen({ ...running, status: 'ARCHIVED' }), (e) => e.code === 'EVENT_CLOSED' && e.status === 400);
        assert.throws(() => ew.assertOpen({ ...running, endDate: at(addDays(t, -1)) }), /ended/);
        assert.throws(() => ew.assertOpen({ ...running, kind: 'PUBLIC', status: 'ARCHIVED' }), /This event is closed/);
        assert.equal(require('../modules/lodging/nights').MAX_NIGHTS, 5);
    });

    await check('Organisation IDs: GSTIN check digit, CIN, NGO Darpan, AISHE and Udyam formats', () => {
        const ids = require('../utils/orgIds');
        assert.equal(ids.check('GSTIN', '27AAPFU0939F1ZV').status, 'VALID');
        assert.equal(ids.check('GSTIN', '27aapfu0939f1zv').status, 'VALID'); // any capitals
        assert.equal(ids.check('GSTIN', '27AAPFU0939F1ZX').status, 'INVALID'); // one character changed
        assert.equal(ids.check('GSTIN', '27AAPFU0939F1Z').status, 'INVALID');
        assert.equal(ids.check('CIN', 'U72200MH2009PTC123456').status, 'VALID');
        assert.equal(ids.check('CIN', 'X72200MH2009PTC123456').status, 'INVALID');
        assert.equal(ids.check('DARPAN', 'MH/2017/0123456').status, 'VALID');
        assert.equal(ids.check('AISHE', 'C-12345').status, 'VALID');
        assert.equal(ids.check('AISHE', 'X-12').status, 'INVALID');
        assert.equal(ids.check('UDYAM', 'UDYAM-MH-12-0012345').status, 'VALID');
        assert.equal(ids.check('REG', 'E-1234/Nashik').status, 'UNCHECKED'); // trust / society numbers have no national format
        assert.equal(ids.normalise('GSTIN', ' 27aapfu 0939f1zv '), '27AAPFU0939F1ZV');
    });

    await check('Pre-booking: 25% deposit rounded up, balance makes up the rest', () => {
        const pb = require('../modules/event/prebook.service');
        assert.deepEqual(pb.split(400, 3), { total: 1200, deposit: 300, balance: 900 });
        assert.deepEqual(pb.split(99, 1), { total: 99, deposit: 25, balance: 74 }); // 24.75 rounds up to 25
        assert.deepEqual(pb.split(333, 5), { total: 1665, deposit: 417, balance: 1248 });
        for (const [price, n] of [[1, 1], [7, 3], [12345, 5]]) {
            const s = pb.split(price, n);
            assert.equal(s.deposit + s.balance, s.total);
        }
        assert.equal(pb.PREBOOK_MAX, 5);
        assert.equal(pb.DEPOSIT_SHARE, 0.25);
    });

    await check('Pre-booking: opens 60 days before a paid public event, tickets go on sale at 45 days', () => {
        const pb = require('../modules/event/prebook.service');
        const startDate = new Date('2027-03-01T12:30:00Z');
        const ev = { kind: 'PUBLIC', ticketPrice: 400, startDate };
        assert.equal(pb.prebookOpensAt(ev).toISOString(), '2026-12-31T12:30:00.000Z'); // 60 days before
        assert.equal(pb.bookingOpensAt(ev).toISOString(), '2027-01-15T12:30:00.000Z'); // 45 days before
        assert.equal(pb.phaseOf(ev, new Date('2026-12-31T12:29:00Z')), 'SOON');
        assert.equal(pb.phaseOf(ev, new Date('2026-12-31T12:30:00Z')), 'PREBOOK'); // opens on the minute
        assert.equal(pb.phaseOf(ev, new Date('2027-01-15T12:29:00Z')), 'PREBOOK');
        assert.equal(pb.phaseOf(ev, new Date('2027-01-15T12:30:00Z')), 'OPEN');
        assert.equal(pb.balanceDueAt(ev).toISOString(), '2027-01-17T12:30:00.000Z'); // 48 hours after sale opens
        // Free events and other kinds never pre-book: always on sale as before
        assert.equal(pb.phaseOf({ kind: 'PUBLIC', ticketPrice: 0, startDate }, new Date('2026-12-01T00:00:00Z')), 'OPEN');
        assert.equal(pb.phaseOf({ kind: 'YATRA', startDate }, new Date('2026-12-01T00:00:00Z')), 'OPEN');
        assert.equal(pb.balanceDueAt({ kind: 'PUBLIC', ticketPrice: 0, startDate }), null);
        // An old host-set date is ignored; the app is sent the computed one
        const shown = pb.withWindow({ ...ev, bookingOpensAt: new Date('2027-02-20T00:00:00Z') });
        assert.equal(shown.bookingOpensAt.toISOString(), '2027-01-15T12:30:00.000Z');
        assert.equal(shown.prebookOpensAt.toISOString(), '2026-12-31T12:30:00.000Z');
    });

    await check('Pre-booking: the 25% deposit is refunded on cancel only with more than 45 days left', () => {
        const pb = require('../modules/event/prebook.service');
        const ev = { kind: 'PUBLIC', ticketPrice: 400, startDate: new Date('2027-03-01T12:30:00Z') };
        const p = { deposit: 300 };
        assert.equal(pb.cancelRefund(p, ev, new Date('2027-01-01T00:00:00Z')), 300); // 59 days left
        assert.equal(pb.cancelRefund(p, ev, new Date('2027-01-15T12:29:00Z')), 300); // just over 45 days
        assert.equal(pb.cancelRefund(p, ev, new Date('2027-01-15T12:30:00Z')), 0); // exactly 45 days: kept
        assert.equal(pb.cancelRefund(p, ev, new Date('2027-02-20T00:00:00Z')), 0);
        assert.equal(pb.refundableUntil(ev).toISOString(), pb.bookingOpensAt(ev).toISOString());
    });

    await check('Razorpay: checkout and webhook signatures are verified with HMAC-SHA256', () => {
        const crypto = require('crypto');
        const saved = { ...process.env };
        process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
        process.env.RAZORPAY_KEY_SECRET = 'unit_key_secret';
        process.env.RAZORPAY_WEBHOOK_SECRET = 'unit_webhook_secret';
        try {
            const rzp = require('../modules/order/razorpay');
            const sig = crypto.createHmac('sha256', 'unit_key_secret').update('order_ABC|pay_XYZ').digest('hex');
            assert.equal(rzp.verifyCheckout({ gatewayOrderId: 'order_ABC', paymentId: 'pay_XYZ', signature: sig }), true);
            assert.equal(rzp.verifyCheckout({ gatewayOrderId: 'order_ABC', paymentId: 'pay_OTHER', signature: sig }), false); // payment swapped
            assert.equal(rzp.verifyCheckout({ gatewayOrderId: 'order_OTHER', paymentId: 'pay_XYZ', signature: sig }), false); // order swapped
            assert.equal(rzp.verifyCheckout({ gatewayOrderId: 'order_ABC', paymentId: 'pay_XYZ', signature: '' }), false);
            const body = Buffer.from('{"event":"payment.captured"}');
            const wsig = crypto.createHmac('sha256', 'unit_webhook_secret').update(body).digest('hex');
            assert.equal(rzp.verifyWebhook(body, wsig), true);
            assert.equal(rzp.verifyWebhook(Buffer.from('{"event":"payment.captured" }'), wsig), false); // body changed
            assert.equal(rzp.paise(450), 45000);
            assert.equal(rzp.paise(99.99), 9999);
            assert.deepEqual(rzp.describe({ method: 'upi', vpa: 'ramesh@okaxis' }), { method: 'UPI', account: 'ramesh@okaxis' });
            assert.deepEqual(rzp.describe({ method: 'card', card: { last4: '1111' } }), { method: 'CARD', account: '**** 1111' });
        } finally {
            process.env = saved;
        }
    });

    await check('Payments: demo gateway without keys, Razorpay with keys, never the demo when Razorpay is forced', () => {
        const saved = { ...process.env };
        try {
            const { gateway, providerName } = require('../modules/order/payment');
            delete process.env.PAYMENT_PROVIDER;
            delete process.env.RAZORPAY_KEY_ID;
            delete process.env.RAZORPAY_KEY_SECRET;
            assert.equal(providerName(), 'SIMULATED');
            assert.equal(gateway().name, 'SIMULATED');
            process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
            process.env.RAZORPAY_KEY_SECRET = 'unit_key_secret';
            assert.equal(providerName(), 'RAZORPAY');
            assert.equal(gateway().name, 'RAZORPAY');
            delete process.env.RAZORPAY_KEY_SECRET;
            process.env.PAYMENT_PROVIDER = 'RAZORPAY';
            assert.throws(() => gateway(), /not set up/);
        } finally {
            process.env = saved;
        }
    });

    await check('Razorpay refunds of orders paid before it was switched on move no real money', async () => {
        const saved = { ...process.env };
        process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
        process.env.RAZORPAY_KEY_SECRET = 'unit_key_secret';
        try {
            const { gateway } = require('../modules/order/payment');
            const r = await gateway().refund({ amount: 100, reference: 'SIMUPI1A2B3C4D5E', idempotencyKey: 'order-refund:x' });
            assert.equal(r.ok, true);
            assert.match(r.reference, /^SIMREFUND/);
        } finally {
            process.env = saved;
        }
    });

    console.log(`\n${passed} passed, ${failed} failed (today in IST: ${istDate()})`);
    process.exit(failed ? 1 : 0);
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
