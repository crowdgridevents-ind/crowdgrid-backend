const express = require('express');
const rateLimit = require('express-rate-limit');
const orders = require('./order.service');
const { requireAuth, requirePermission } = require('../../middleware/auth');

const router = express.Router();

// Slow down card / UPI guessing: 10 payment attempts per user per 15 minutes
const payAttempts = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    keyGenerator: (req) => `user:${req.user?._id}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many payment attempts. Please wait 15 minutes.' },
});

// Test UPI QR (Razorpay test keys only): the scanned link opens a page that needs no login.
// The random token in the link is the permission; it works for one order for 10 minutes.
const qrAttempts = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many attempts. Please wait a few minutes.' },
});
router.get('/upi-qr/:token', qrAttempts, async (req, res) => {
    res.json(await orders.upiQrInfo(req.params.token));
});
router.post('/upi-qr/:token', qrAttempts, async (req, res) => {
    res.json(await orders.answerUpiQr(req.params.token, req.body?.decision));
});

router.use(requireAuth);

// POST /api/orders  { items: [{ kind: 'LODGING'|'TRANSIT', refId, input }] }
router.post('/', requirePermission('booking:create'), async (req, res) => {
    res.status(201).json(await orders.create(req.user, req.body?.items));
});

router.get('/mine', async (req, res) => {
    res.json(await orders.mine(req.user));
});

// Which payment gateway checkout should use (Razorpay's key id is public; the secret never leaves the server)
router.get('/payment-config', (req, res) => {
    res.json(orders.paymentConfig());
});

// Razorpay step 1: the Razorpay order Checkout opens with. Step 2 is POST /:id/pay with what Checkout returned.
router.post('/:id/razorpay', requirePermission('booking:create'), payAttempts, async (req, res) => {
    res.json(await orders.startPayment(req.params.id, req.user));
});

// Test UPI QR for an unpaid order (Razorpay test keys only)
router.post('/:id/upi-qr', requirePermission('booking:create'), payAttempts, async (req, res) => {
    res.json(await orders.startUpiQr(req.params.id, req.user));
});

router.get('/:id', async (req, res) => {
    res.json(await orders.get(req.params.id, req.user));
});

// POST /api/orders/:id/pay  { method: 'UPI', upiId } or { method: 'CARD', cardNumber, expiry, cvv }
router.post('/:id/pay', requirePermission('booking:create'), payAttempts, async (req, res) => {
    res.json(await orders.pay(req.params.id, req.user, req.body || {}));
});

router.post('/:id/cancel', async (req, res) => {
    res.json(await orders.cancel(req.params.id, req.user));
});

module.exports = router;
