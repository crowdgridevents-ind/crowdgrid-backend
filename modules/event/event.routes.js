const express = require('express');
const rateLimit = require('express-rate-limit');
const events = require('./event.service');
const prebook = require('./prebook.service');
const { requireAuth, requirePermission } = require('../../middleware/auth');

const router = express.Router();

// Any change made through /api/events (create, edit, archive, codes, registrations)
// clears the cached public list once the change has been written.
router.use((req, res, next) => {
    if (req.method !== 'GET') res.on('finish', () => res.statusCode < 400 && events.clearListCache());
    next();
});


// Access-code guessing: 5 wrong codes per user per 15 minutes (correct codes don't count)
const codeAttempts = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `user:${req.user.id}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many wrong access codes. Please wait 15 minutes and try again.' },
});

// Corporate Admin dashboard (declared before /:id so "corporate" is not read as an id)
router.post('/corporate/redeem', requireAuth, codeAttempts, async (req, res) => {
    res.json(await events.findByAccessCode(req.body && req.body.code));
});

// Public events this host created, with tickets sold and revenue
router.get('/hosted/mine', requireAuth, async (req, res) => {
    res.json(await events.hostedEvents(req.user));
});

router.get('/corporate/mine', requireAuth, async (req, res) => {
    res.json(await events.myCorporateEvents(req.user));
});

// This account's pre-bookings (paying for them goes through /api/orders: PREBOOK and BALANCE items)
router.get('/prebookings/mine', requireAuth, async (req, res) => {
    res.json(await prebook.mine(req.user));
});

// Cancel a pre-booking: the 25% deposit is refunded if more than 45 days are left before the event
router.post('/prebookings/:prebookingId/cancel', requireAuth, async (req, res) => {
    res.json(await prebook.cancel(req.params.prebookingId, req.user));
});

// Public event data may be reused by the browser for 15 s and served stale for a minute
// while it refreshes: moving between pages does not ask the server again.
const SHORT_PUBLIC_CACHE = 'public, max-age=15, stale-while-revalidate=60';

router.get('/', async (req, res) => {
    const list = await events.list({ kind: req.query.kind && String(req.query.kind) });
    res.set('Cache-Control', SHORT_PUBLIC_CACHE);
    res.json(list);
});

router.get('/:id', async (req, res) => {
    const event = await events.get(req.params.id);
    res.set('Cache-Control', SHORT_PUBLIC_CACHE);
    res.json(event);
});

// Kind-specific permission (public vs corporate) is checked inside the service
router.post('/', requireAuth, async (req, res) => {
    res.status(201).json(await events.create(req.body, req.user));
});

router.put('/:id', requireAuth, async (req, res) => {
    res.json(await events.update(req.params.id, req.body, req.user));
});

router.delete('/:id', requireAuth, async (req, res) => {
    res.json(await events.archive(req.params.id, req.user));
});

router.get('/:id/my-tickets', requireAuth, async (req, res) => {
    res.json(await events.myTicketCount(req.params.id, req.user));
});

router.get('/:id/my-prebooked', requireAuth, async (req, res) => {
    res.json(await prebook.myCount(req.params.id, req.user));
});

// Free public events (none today: all public events are paid and go through /api/orders)
router.post('/:id/register', requireAuth, requirePermission('booking:create'), async (req, res) => {
    res.status(201).json(await events.register(req.params.id, req.user, { people: req.body?.people }));
});

router.post('/:id/corporate/verify', requireAuth, codeAttempts, async (req, res) => {
    res.json(await events.verifyCorporateCode(req.params.id, req.body && req.body.code, req.user));
});

router.post('/:id/corporate/badge', requireAuth, requirePermission('booking:create'), codeAttempts, async (req, res) => {
    res.status(201).json(await events.claimCorporateBadge(req.params.id, req.user, req.body || {}));
});

router.get('/:id/corporate/code', requireAuth, async (req, res) => {
    res.json(await events.getCorporateCode(req.params.id, req.user));
});

router.post('/:id/corporate/code', requireAuth, async (req, res) => {
    res.json(await events.regenerateCorporateCode(req.params.id, req.user));
});

router.post('/:id/corporate/invitees', requireAuth, async (req, res) => {
    res.json(await events.addInvitees(req.params.id, req.user, req.body || {}));
});

router.post('/:id/corporate/invitees/remove', requireAuth, async (req, res) => {
    res.json(await events.removeInvitee(req.params.id, req.user, req.body || {}));
});

router.get('/:id/attendees', requireAuth, async (req, res) => {
    res.json(await events.publicAttendees(req.params.id, req.user));
});

router.get('/:id/corporate/attendees', requireAuth, async (req, res) => {
    res.json(await events.corporateAttendees(req.params.id, req.user));
});

module.exports = router;
