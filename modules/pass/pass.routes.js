const express = require('express');
const rateLimit = require('express-rate-limit');
const passes = require('./pass.service');
const cancellation = require('./cancel.service');
const { requireAuth, requirePermission } = require('../../middleware/auth');

const router = express.Router();

// My Yatra Passbook: every pass the user holds, each with its signed QR payload
router.get('/mine', requireAuth, async (req, res) => {
    res.json(await passes.listMine(req.user._id));
});

// One personal QR for all of my passes. POST with { reset: true } to issue a new one.
router.get('/my-qr', requireAuth, async (req, res) => {
    res.json(await passes.myQr(req.user));
});
router.post('/my-qr/reset', requireAuth, async (req, res) => {
    res.json(await passes.myQr(req.user, { reset: true }));
});

// Public, no login: what a pass QR is (opened when a normal phone camera scans it).
// Read only, never redeems. Own tighter limit so nobody can sweep codes.
const viewLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { valid: false, message: 'Too many look-ups. Please wait a minute and try again.' },
});
router.get('/view/:code', viewLimiter, async (req, res) => {
    const { status, body } = await passes.viewQr(String(req.params.code || ''));
    res.set('Cache-Control', 'no-store');
    res.status(status).json(body);
});

// Ground staff QR scanner. Body: { qr, service?: ANY|FOOD|LODGING|TRANSIT|ENTRY|VOLUNTEER, passId? }
router.post('/scan', requireAuth, requirePermission('pass:scan'), async (req, res) => {
    const qr = passes.requireQr(req.body && req.body.qr);
    const service = String(req.body?.service || 'ANY').toUpperCase();
    const passId = req.body?.passId ? String(req.body.passId) : undefined;
    res.json(await passes.scan(qr, req.user, { service: passes.SERVICE_TYPES[service] !== undefined ? service : 'ANY', passId }));
});

// Cancel from the passbook: first the quote for the pop-up, then the cancellation
router.get('/:id/cancel-quote', requireAuth, async (req, res) => {
    res.json(await cancellation.quote(req.params.id, req.user));
});
router.post('/:id/cancel', requireAuth, async (req, res) => {
    res.json(await cancellation.cancel(req.params.id, req.user));
});

module.exports = router;
