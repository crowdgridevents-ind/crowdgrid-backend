const mongoose = require('mongoose');
const Order = require('./order.model');
const { gateway, providerName, simulated } = require('./payment');
const rzp = require('./razorpay');
const lodging = require('../lodging/lodging.service');
const transit = require('../transit/transit.service');
const events = require('../event/event.service');
const prebook = require('../event/prebook.service');
const { Pass } = require('../pass/pass.model');
const { toClient } = require('../pass/pass.service');
const audit = require('../audit/audit.service');
const { HttpError, badRequest, notFound, conflict } = require('../../utils/httpError');
const realtime = require('../../utils/realtime');
const { groupSize } = require('../../utils/limits');
const { personName } = require('../../utils/validate');
const crypto = require('crypto');

/** Names of the people a ticket or bus pass is for: optional, but when sent there must be one valid name per person. */
const guestNamesFor = (raw, people) => {
    const list = raw.input?.guestNames;
    if (list === undefined || list === null) return {};
    if (!Array.isArray(list) || list.length !== people) throw badRequest(`Enter one name for each of the ${people} ${people === 1 ? 'person' : 'people'}`);
    return { guestNames: list.map((n, i) => personName(n, people === 1 ? 'Name' : `Name of person ${i + 1}`)) };
};

const MAX_ITEMS = 10;
const ORDER_TTL_MIN = 15; // an unpaid order (and its server-side prices) lapses after this
const User = require('../auth/user.model');
const STUCK_PAYMENT_MIN = 5; // a payment still "processing" after this is treated as interrupted

/** Prices one cart line on the server (the browser's price is never trusted). */
const priceItem = async (raw, user, inCart = null) => {
    const kind = String(raw?.kind || '').toUpperCase();
    const refId = String(raw?.refId || '');
    if (!mongoose.isValidObjectId(refId)) throw badRequest('Invalid item in cart');
    if (kind === 'LODGING') {
        const input = {
            beds: Number(raw.input?.beds),
            checkIn: raw.input?.checkIn && String(raw.input.checkIn),
            checkOut: raw.input?.checkOut && String(raw.input.checkOut),
            guestNames: Array.isArray(raw.input?.guestNames) ? raw.input.guestNames.map((n) => String(n).slice(0, 60)).slice(0, 5) : [], // one name per bed, up to 5
            ...(Array.isArray(raw.input?.bedNos) ? { bedNos: raw.input.bedNos.slice(0, 5).map(Number) } : {}), // beds chosen on the map
        };
        const q = await lodging.quote(refId, input, { requireNames: true, user, inCart });
        return { kind, refId, input: { ...input, ...q.stay }, label: q.label, detail: q.detail, amount: q.amount };
    }
    if (kind === 'TRANSIT') {
        const people = groupSize(raw.input?.people, 'people on one bus pass');
        const q = await transit.quote(refId, people, raw.input?.date ? String(raw.input.date) : undefined);
        return { kind, refId, input: { people, date: q.day, ...guestNamesFor(raw, people) }, label: q.label, detail: q.detail, amount: q.amount };
    }
    if (kind === 'EVENT') {
        const people = groupSize(raw.input?.people, 'tickets');
        const q = await events.quote(refId, user, people);
        return { kind, refId, input: { people, ...guestNamesFor(raw, people) }, label: q.label, detail: q.detail, amount: q.amount };
    }
    if (kind === 'PREBOOK') {
        // Several pre-booking lines for one event in the same cart must stay within the limit together
        const key = `prebook:${refId}`;
        const already = inCart?.get(key) || 0;
        const q = await prebook.quote(refId, user, raw.input?.people, { alsoInCart: already });
        inCart?.set(key, already + q.people);
        return { kind, refId, input: { people: q.people, ...guestNamesFor(raw, q.people) }, label: q.label, detail: q.detail, amount: q.amount };
    }
    if (kind === 'BALANCE') {
        const key = `balance:${refId}`;
        if (inCart?.has(key)) throw badRequest('This pre-booking is already in your cart');
        inCart?.set(key, 1);
        const q = await prebook.balanceQuote(refId, user);
        return { kind, refId, input: {}, label: q.label, detail: q.detail, amount: q.amount };
    }
    throw badRequest('Only paid camps, bus passes and event tickets go through checkout');
};

const toView = (order, passes = []) => {
    const o = order.toObject ? order.toObject() : order;
    if (o.payment) {
        const { qrTokenHash, ...payment } = o.payment; // eslint-disable-line no-unused-vars
        o.payment = payment;
    }
    return { ...o, passes: passes.map(toClient) };
};

/** Creates a PENDING order from the cart, priced on the server. */
const create = async (user, items) => {
    if (!Array.isArray(items) || items.length === 0) throw badRequest('Your cart is empty');
    if (items.length > MAX_ITEMS) throw badRequest(`At most ${MAX_ITEMS} items per order`);
    const priced = [];
    const inCart = new Map(); // beds per night across the cart, so two camp items cannot pass the limit together
    for (const raw of items) {
        try {
            priced.push(await priceItem(raw, user, inCart));
        } catch (err) {
            throw new HttpError(err.status || 400, `${raw?.label || 'An item'}: ${err.message}`);
        }
    }
    const total = priced.reduce((s, i) => s + i.amount, 0);
    const order = await Order.create({ userId: user._id, items: priced, total, expiresAt: new Date(Date.now() + ORDER_TTL_MIN * 60000) });
    return toView(order);
};

const findMine = async (orderId, user) => {
    if (!mongoose.isValidObjectId(orderId)) throw notFound('Order not found');
    const order = await Order.findOne({ _id: orderId, userId: user._id });
    if (!order) throw notFound('Order not found');
    return order;
};

/** Issues the passes for a paid order; anything that can no longer be issued is refunded. */
const fulfil = async (order, user) => {
    let due = 0; // only what failed in THIS run; earlier refunds and pass cancellations are already handled
    for (const item of order.items) {
        if (item.status !== 'PENDING') continue;
        const paidByOrder = { _id: order._id, amount: item.amount };
        try {
            if (item.kind === 'PREBOOK') {
                // The deposit holds seats; the entry ticket comes when the rest is paid
                const res = await prebook.create(item.refId, user, { paidByOrder, people: item.input?.people });
                item.status = 'ISSUED';
                item.prebookingId = res.prebooking._id;
                continue;
            }
            const res =
                item.kind === 'LODGING'
                    ? await lodging.book(item.refId, user, item.input || {}, { paidByOrder })
                    : item.kind === 'EVENT'
                      ? await events.register(item.refId, user, { paidByOrder, people: item.input?.people })
                      : item.kind === 'BALANCE'
                        ? await prebook.confirm(item.refId, user, { paidByOrder })
                        : await transit.boardingPass(item.refId, user, { paidByOrder, people: item.input?.people, date: item.input?.date });
            if (res.existing) throw new Error('You already had a pass for this today');
            item.status = 'ISSUED';
            item.passId = res.pass._id;
            // Who the pass is for, shown on the pass as "Guests" (camps already store their guest names)
            if (item.kind !== 'LODGING' && item.input?.guestNames?.length) {
                await Pass.updateOne({ _id: res.pass._id }, { $set: { 'details.guests': item.input.guestNames } });
                if (res.pass.details) res.pass.details.guests = item.input.guestNames;
            }
            if (item.kind === 'BALANCE') item.prebookingId = item.refId;
        } catch (err) {
            item.status = 'FAILED';
            item.error = err.message;
            order.refunded += item.amount;
            due += item.amount;
        }
    }
    if (due > 0) {
        // One key per owed amount, reused on every retry so a real gateway can spot a repeat
        const key = `order-refund:${order._id}:${new mongoose.Types.ObjectId()}`;
        // The money must go back, but a gateway error here must not undo the payment record:
        // the order stays PAID and the refund is marked pending, so it can be retried and is never charged again.
        try {
            const r = await gateway().refund({ amount: due, reference: order.payment.reference, idempotencyKey: key });
            order.payment.refundReference = r.reference;
        } catch (err) {
            order.payment.refundPending = true;
            order.payment.refundPendingAmount = (order.payment.refundPendingAmount || 0) + due;
            order.payment.refundKey = key; // a bigger owed amount is a new refund, so it gets the new key
            order.payment.lastError = `Refund of ₹${order.payment.refundPendingAmount} not sent yet: ${err.message}`;
            console.error(`[orders] refund failed for order ${order._id}: ${err.message}`);
        }
    }
};

/**
 * Pays an order through the payment gateway (simulated by default).
 * The PENDING -> PROCESSING switch is atomic, so a double tap on "Pay"
 * can never charge twice or issue passes twice.
 */
const pay = async (orderId, user, body = {}) => {
    const order = await findMine(orderId, user);
    // Real payments: the customer has already paid in Razorpay Checkout; check it and finish
    // Test UPI: Razorpay runs UPI QR and app payments only with live keys, so while the keys are test keys
    // a UPI payment can be practised with the demo gateway. Never available with live keys.
    const testUpi = order.total > 0 && providerName() === 'RAZORPAY' && rzp.isTestMode()
        && String(body.method || '').toUpperCase() === 'UPI' && body.testUpi === true;
    if (order.total > 0 && providerName() === 'RAZORPAY' && !testUpi) return payWithRazorpay(order, user, body);
    const now = new Date();
    if (order.status === 'PENDING' && order.expiresAt && order.expiresAt <= now) {
        await Order.updateOne({ _id: order._id, status: 'PENDING' }, { $set: { status: 'CANCELLED', 'payment.lastError': 'Expired before payment' } });
        throw new HttpError(410, `This order expired after ${ORDER_TTL_MIN} minutes without payment. Please check out again so prices and places are rechecked.`);
    }
    const locked = await Order.findOneAndUpdate(
        { _id: order._id, status: 'PENDING', $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] },
        { $set: { status: 'PROCESSING', processingAt: now } },
        { returnDocument: 'after' }
    );
    if (!locked) {
        if (order.status === 'PAID') throw conflict('This order is already paid');
        if (order.status === 'CANCELLED') throw conflict('This order was cancelled or expired. Please check out again.');
        throw conflict('Payment is already in progress for this order');
    }

    const method = locked.total === 0 ? 'FREE' : String(body.method || '').toUpperCase();
    // A ₹0 order (free items only) is confirmed without going to the payment gateway
    const result =
        locked.total === 0
            ? { ok: true, account: '-', reference: `FREE${String(locked._id).slice(-8).toUpperCase()}` }
            : await (testUpi ? simulated : gateway()).charge({
                  amount: locked.total,
                  method,
                  upiId: body.upiId,
                  cardNumber: body.cardNumber,
                  expiry: body.expiry,
                  cvv: body.cvv,
              });
    if (!result.ok) {
        await Order.updateOne({ _id: locked._id }, { $set: { status: 'PENDING', 'payment.lastError': result.message } });
        throw new HttpError(402, result.message);
    }
    return markPaidAndFulfil(locked, user, result, method, locked.total === 0 ? 'NONE' : testUpi ? simulated.name : gateway().name);
};

/**
 * Money is in: record it, then issue the passes (refunding any item that can no longer be issued).
 * Shared by the demo gateway, Razorpay Checkout, Razorpay webhooks and the reconcile sweep.
 */
const markPaidAndFulfil = async (locked, user, result, method, provider) => {
    // Save "PAID" the moment the charge succeeds, before issuing passes: if anything after this fails,
    // the order can never drop back to unpaid (the 5-minute sweep only resets orders without paidAt).
    locked.status = 'PAID';
    locked.payment = {
        provider,
        ...(locked.payment?.gatewayOrderId ? { gatewayOrderId: locked.payment.gatewayOrderId } : {}),
        method,
        account: result.account,
        reference: result.reference,
        paidAt: new Date(),
    };
    await Order.updateOne({ _id: locked._id }, { $set: { status: 'PAID', payment: locked.payment }, $unset: { processingAt: 1 } });
    try {
        await fulfil(locked, user);
    } finally {
        await locked.save(); // item results and any refund, even if fulfilment stopped part-way
    }

    audit.record({
        actor: user,
        action: 'PAYMENT',
        targetType: 'Order',
        targetId: locked._id,
        summary: `${user.name} paid ₹${locked.total} (${method}, ${result.reference})${locked.refunded ? `, ₹${locked.refunded} refunded` : ''}`,
    });
    realtime.notify('control', 'sales', { orderId: String(locked._id) });
    const passes = await Pass.find({ _id: { $in: locked.items.map((i) => i.passId).filter(Boolean) } });
    return toView(locked, passes);
};

/* ------------------------------------------------------------------ Razorpay */

/** What the checkout page needs: which gateway is on, and Razorpay's public key id. */
const paymentConfig = () => {
    const provider = providerName();
    if (provider !== 'RAZORPAY') return { provider: 'SIMULATED' };
    return { provider, ready: rzp.configured(), keyId: rzp.keyId(), testMode: rzp.isTestMode(), testUpi: rzp.isTestMode() };
};

const ownerOf = async (order) => {
    const owner = await User.findById(order.userId).select('name role countryCode phone email providerId').lean();
    return owner && { ...owner, id: String(owner._id) };
};

/**
 * Step 1 of a Razorpay payment: a Razorpay order for this CrowdGrid order (created once, reused if
 * the person reopens Checkout), and what the browser needs to open Checkout with it.
 */
const startPayment = async (orderId, user) => {
    gateway(); // 503 if Razorpay is chosen but its keys are missing
    if (providerName() !== 'RAZORPAY') throw badRequest('Online payment is not switched on');
    const order = await findMine(orderId, user);
    if (order.status === 'PAID') throw conflict('This order is already paid');
    if (order.status !== 'PENDING' || (order.expiresAt && order.expiresAt <= new Date())) {
        throw new HttpError(410, `This order expired after ${ORDER_TTL_MIN} minutes without payment. Please check out again so prices and places are rechecked.`);
    }
    if (!(order.total > 0)) throw badRequest('Nothing to pay');
    let gatewayOrderId = order.payment?.gatewayOrderId;
    if (!gatewayOrderId) {
        const created = await rzp.createOrder({ amount: order.total, receipt: String(order._id), notes: { crowdgridOrderId: String(order._id) } });
        // Two tabs at once: keep whichever Razorpay order was saved first
        const saved = await Order.findOneAndUpdate(
            { _id: order._id, 'payment.gatewayOrderId': { $exists: false } },
            { $set: { 'payment.gatewayOrderId': created.id, 'payment.provider': 'RAZORPAY' } },
            { returnDocument: 'after' }
        );
        gatewayOrderId = saved ? created.id : (await Order.findById(order._id, 'payment.gatewayOrderId').lean()).payment.gatewayOrderId;
    }
    const contact = user.phone ? `+${user.countryCode || '91'}${user.phone}` : undefined;
    return {
        keyId: rzp.keyId(),
        gatewayOrderId,
        amount: rzp.paise(order.total),
        currency: 'INR',
        name: 'CrowdGrid',
        description: order.items.map((i) => i.label).join(', ').slice(0, 250),
        prefill: { name: user.name, ...(contact ? { contact } : {}), ...(user.email ? { email: user.email } : {}) },
        expiresAt: order.expiresAt,
    };
};

/** Asks Razorpay whether `paymentId` really paid this order in full; captures it if it was only authorised. */
const confirmRazorpay = async (order, paymentId) => {
    let p = await rzp.fetchPayment(paymentId);
    if (p.order_id !== order.payment?.gatewayOrderId) return { ok: false, message: 'This payment belongs to a different order' };
    if (p.currency !== 'INR' || p.amount !== rzp.paise(order.total)) return { ok: false, message: 'The amount paid does not match the order' };
    if (p.status === 'authorized') p = await rzp.capture(p.id, order.total);
    if (p.status !== 'captured') return { ok: false, message: p.error_description || 'The payment did not go through' };
    return { ok: true, ...rzp.describe(p), reference: p.id };
};

/**
 * Finishes an order Razorpay says was paid. Called from the browser (after Checkout), the webhook
 * and the sweep, possibly at the same moment: the switch to PROCESSING is atomic, so only one of
 * them records the payment and issues passes. An order that had already expired is still honoured
 * (the money was taken); items that can no longer be issued are refunded as usual.
 */
const completeRazorpay = async (orderId, paymentId, user) => {
    const locked = await Order.findOneAndUpdate(
        { _id: orderId, status: { $in: ['PENDING', 'CANCELLED'] }, 'payment.paidAt': { $exists: false } },
        { $set: { status: 'PROCESSING', processingAt: new Date() } },
        { returnDocument: 'after' }
    );
    if (!locked) {
        const current = await Order.findById(orderId);
        if (current?.status === 'PAID') {
            const passes = await Pass.find({ _id: { $in: current.items.map((i) => i.passId).filter(Boolean) } });
            return toView(current, passes); // already finished (by the webhook, say): same receipt
        }
        throw conflict('This payment is already being confirmed. Your passes will be in your passbook in a minute.');
    }
    let result;
    try {
        result = await confirmRazorpay(locked, paymentId);
    } catch (err) {
        await Order.updateOne({ _id: locked._id, status: 'PROCESSING' }, { $set: { status: 'PENDING', 'payment.lastError': err.message }, $unset: { processingAt: 1 } });
        throw new HttpError(502, 'Could not reach Razorpay to confirm the payment. If money was taken, your booking is confirmed automatically within a few minutes, or refunded.');
    }
    if (!result.ok) {
        await Order.updateOne({ _id: locked._id, status: 'PROCESSING' }, { $set: { status: 'PENDING', 'payment.lastError': result.message }, $unset: { processingAt: 1 } });
        throw new HttpError(402, result.message);
    }
    return markPaidAndFulfil(locked, user, result, result.method, 'RAZORPAY');
};

/** Step 2: the browser sends what Checkout returned; only a valid signature is trusted. */
const payWithRazorpay = async (order, user, body) => {
    gateway(); // 503 if keys are missing
    if (order.status === 'PAID') return get(order._id, user);
    const paymentId = String(body.razorpay_payment_id || '');
    const gatewayOrderId = order.payment?.gatewayOrderId;
    const valid = gatewayOrderId && body.razorpay_order_id === gatewayOrderId && rzp.verifyCheckout({ gatewayOrderId, paymentId, signature: body.razorpay_signature });
    if (!valid) throw new HttpError(402, 'We could not verify this payment. If money was taken, it is confirmed or refunded automatically within a few minutes.');
    return completeRazorpay(order._id, paymentId, user);
};

/**
 * Razorpay webhook (payment.captured / payment.authorized / order.paid). Covers a person who paid
 * and then closed the tab, or lost signal, before the browser could report back.
 */
const handleWebhook = async (rawBody, signature) => {
    if (!rzp.verifyWebhook(rawBody, signature)) throw new HttpError(400, 'Invalid webhook signature');
    let event;
    try {
        event = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
    } catch {
        throw new HttpError(400, 'Invalid webhook body');
    }
    if (!['payment.captured', 'payment.authorized', 'order.paid'].includes(event.event)) return { ok: true, ignored: event.event };
    const p = event.payload?.payment?.entity;
    if (!p?.id || !p?.order_id) return { ok: true, ignored: 'no payment' };
    const order = await Order.findOne({ 'payment.gatewayOrderId': p.order_id });
    if (!order || order.status === 'PAID') return { ok: true }; // not ours, or already done (Razorpay auto-refunds a second payment on a paid order)
    const owner = await ownerOf(order);
    if (!owner) return { ok: true, ignored: 'no owner' };
    try {
        await completeRazorpay(order._id, p.id, owner);
    } catch (err) {
        if (err.status === 409) return { ok: true }; // the browser is finishing it right now
        throw err; // Razorpay retries the webhook
    }
    return { ok: true };
};

/**
 * Safety net for when neither the browser nor a webhook reported a payment: orders that opened
 * Razorpay Checkout but never finished are checked with Razorpay (once an hour, for a day).
 */
const reconcileRazorpay = async (now = new Date()) => {
    if (providerName() !== 'RAZORPAY' || !rzp.configured()) return 0;
    const candidates = await Order.find({
        status: { $in: ['PENDING', 'CANCELLED'] },
        'payment.gatewayOrderId': { $exists: true },
        'payment.paidAt': { $exists: false },
        createdAt: { $lte: new Date(now - 20 * 60000), $gte: new Date(now - 24 * 3600000) },
        $or: [{ 'payment.reconciledAt': { $exists: false } }, { 'payment.reconciledAt': { $lte: new Date(now - 3600000) } }],
    })
        .limit(20)
        .lean();
    let done = 0;
    for (const order of candidates) {
        await Order.updateOne({ _id: order._id }, { $set: { 'payment.reconciledAt': now } });
        try {
            const paid = (await rzp.orderPayments(order.payment.gatewayOrderId)).find((p) => p.status === 'captured' || p.status === 'authorized');
            if (!paid) continue;
            const owner = await ownerOf(order);
            if (!owner) continue;
            await completeRazorpay(order._id, paid.id, owner);
            done += 1;
        } catch (e) {
            console.error(`[razorpay] reconcile of order ${order._id} failed: ${e.message}`);
        }
    }
    return done;
};

const get = async (orderId, user) => {
    const order = await findMine(orderId, user);
    const passes = await Pass.find({ _id: { $in: order.items.map((i) => i.passId).filter(Boolean) } });
    return toView(order, passes);
};

const mine = async (user) => Order.find({ userId: user._id }).sort({ createdAt: -1 }).limit(50).lean();

const cancel = async (orderId, user) => {
    const order = await Order.findOneAndUpdate(
        { _id: orderId, userId: user._id, status: 'PENDING' },
        { $set: { status: 'CANCELLED' } },
        { returnDocument: 'after' }
    );
    if (!order) throw conflict('Only unpaid orders can be cancelled');
    return { message: 'Order cancelled' };
};

/**
 * Housekeeping, run every few minutes by server.js:
 *  - unpaid orders older than ORDER_TTL_MIN are cancelled;
 *  - payments stuck in PROCESSING for STUCK_PAYMENT_MIN (the server stopped mid-payment)
 *    go back to PENDING so the pilgrim can try again. With the simulated gateway nothing
 *    was charged; with a real gateway (Razorpay), ask the gateway for the payment's status
 *    first and only reset when it says the payment did not go through.
 */
const sweep = async (now = new Date()) => {
    const expired = await Order.updateMany(
        { status: 'PENDING', expiresAt: { $lte: now } },
        { $set: { status: 'CANCELLED', 'payment.lastError': 'Expired before payment' } }
    );
    const stuck = await Order.updateMany(
        { status: 'PROCESSING', 'payment.paidAt': { $exists: false }, processingAt: { $lte: new Date(now - STUCK_PAYMENT_MIN * 60000) } },
        { $set: { status: 'PENDING', 'payment.lastError': 'The payment was interrupted and not completed. Please try again.' }, $unset: { processingAt: 1 } }
    );
    // Paid, but the server stopped before every pass was issued: finish the job (or refund what can no longer be issued)
    let finished = 0;
    const unfinished = await Order.find({ status: 'PAID', 'items.status': 'PENDING', 'payment.paidAt': { $lte: new Date(now - STUCK_PAYMENT_MIN * 60000) } }).limit(20);
    for (const order of unfinished) {
        try {
            const owner = await User.findById(order.userId).select('name role countryCode phone providerId').lean();
            if (!owner) continue;
            await fulfil(order, { ...owner, id: String(owner._id) });
            await order.save();
            finished += 1;
        } catch (e) {
            console.error(`[orders] could not finish paid order ${order._id}: ${e.message}`);
        }
    }
    // Refunds the gateway refused earlier: orders (items that could not be issued) and cancelled passes
    let refunds = 0;
    for (const { _id } of await Order.find({ status: 'PAID', 'payment.refundPending': true }, '_id').limit(20).lean()) {
        // Lease first, so two servers (or two sweeps) never send the same refund at once
        const order = await Order.findOneAndUpdate(
            { _id, 'payment.refundPending': true, $or: [{ 'payment.refundLeaseUntil': { $exists: false } }, { 'payment.refundLeaseUntil': { $lt: new Date() } }] },
            { $set: { 'payment.refundLeaseUntil': new Date(Date.now() + 5 * 60000) } },
            { returnDocument: 'after' }
        ).lean();
        if (!order) continue;
        // Older records have no owed amount stored: everything refunded on the order was this refund
        const amount = order.payment.refundPendingAmount ?? order.refunded;
        try {
            const r = await gateway().refund({ amount, reference: order.payment.reference, idempotencyKey: order.payment.refundKey || `order-refund:${order._id}` });
            const marked = await Order.updateOne(
                { _id, 'payment.refundPending': true },
                { $set: { 'payment.refundReference': r.reference }, $unset: { 'payment.refundPending': 1, 'payment.refundPendingAmount': 1, 'payment.refundLeaseUntil': 1, 'payment.refundKey': 1, 'payment.lastError': 1 } }
            );
            refunds += marked.modifiedCount;
        } catch (e) {
            await Order.updateOne({ _id }, { $unset: { 'payment.refundLeaseUntil': 1 } }).catch(() => {});
            console.error(`[refunds] order ${_id}: retry failed: ${e.message}`);
        }
    }
    refunds += await require('../pass/cancel.service').retryPassRefunds();
    refunds += await prebook.retryRefunds(); // deposits of pre-bookings cancelled before the 45-day mark
    // Razorpay payments nobody reported back (tab closed, no webhook): ask Razorpay
    let reconciled = 0;
    try {
        reconciled = await reconcileRazorpay(now);
    } catch (e) {
        console.error(`[razorpay] reconcile sweep failed: ${e.message}`);
    }
    // Pre-bookings whose 48-hour payment window has closed: release the seats (the deposit is kept)
    let lapsed = 0;
    try {
        lapsed = await prebook.lapseDue(now);
    } catch (e) {
        console.error(`[prebook] lapse sweep failed: ${e.message}`);
    }
    return { expired: expired.modifiedCount, unstuck: stuck.modifiedCount, finished, refunds, reconciled, lapsed };
};

/* ------------------------------------------------------------- Test UPI QR */
// Razorpay shows real UPI QR codes only with live keys. While the keys are test keys, checkout shows its
// own QR: it links to a CrowdGrid page where the payer approves or declines, like in a UPI app.
// The link carries a random token (only its hash is stored) that works for one order for 10 minutes.

const QR_TTL_MIN = 10;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const requireTestUpi = () => {
    if (providerName() !== 'RAZORPAY' || !rzp.isTestMode()) throw badRequest('Test UPI QR is only available while Razorpay test keys are in use');
};

/** Makes the QR for an unpaid order of the user. A new QR replaces the old one. */
const startUpiQr = async (orderId, user) => {
    requireTestUpi();
    const order = await findMine(orderId, user);
    if (order.status === 'PAID') throw conflict('This order is already paid');
    if (order.status !== 'PENDING' || (order.expiresAt && order.expiresAt <= new Date())) throw conflict('This order has expired. Please check out again.');
    const token = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Math.min(Date.now() + QR_TTL_MIN * 60000, order.expiresAt ? order.expiresAt.getTime() : Infinity));
    await Order.updateOne({ _id: order._id }, { $set: { 'payment.qrTokenHash': hashToken(token), 'payment.qrExpiresAt': expiresAt }, $unset: { 'payment.lastError': 1 } });
    return { token, expiresAt, amount: order.total };
};

const orderForToken = async (token) => {
    requireTestUpi();
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) throw notFound('This payment link is not valid');
    const order = await Order.findOne({ 'payment.qrTokenHash': hashToken(token) });
    if (!order) throw notFound('This payment link is not valid or was replaced by a newer QR code');
    return order;
};

/** What the scanned link shows: who is paid, how much, for what. No personal details. */
const upiQrInfo = async (token) => {
    const order = await orderForToken(token);
    const expired = order.status === 'PENDING' && order.payment?.qrExpiresAt && order.payment.qrExpiresAt <= new Date();
    return {
        payee: 'CrowdGrid',
        amount: order.total,
        items: order.items.map((i) => i.label),
        status: order.status === 'PAID' ? 'PAID' : expired ? 'EXPIRED' : order.status,
        expiresAt: order.payment?.qrExpiresAt,
        lastError: order.payment?.lastError,
    };
};

/** The payer approves or declines on the scanned page. Approving pays the order with the demo gateway. */
const answerUpiQr = async (token, decision) => {
    const order = await orderForToken(token);
    if (order.status === 'PAID') return { status: 'PAID' };
    if (order.payment?.qrExpiresAt && order.payment.qrExpiresAt <= new Date()) throw new HttpError(410, 'This QR code has expired. Make a new one on the payment page.');
    if (String(decision).toUpperCase() !== 'APPROVE') {
        await Order.updateOne({ _id: order._id, status: 'PENDING' }, { $set: { 'payment.lastError': 'Payment declined in the UPI app (test)' } });
        return { status: 'DECLINED' };
    }
    const owner = await User.findById(order.userId);
    if (!owner) throw notFound('Order not found');
    await pay(order._id, owner, { method: 'UPI', upiId: 'scan@upiqr', testUpi: true });
    await Order.updateOne({ _id: order._id }, { $unset: { 'payment.qrTokenHash': 1 } }); // one payment per QR
    return { status: 'PAID' };
};

module.exports = { create, pay, get, mine, cancel, sweep, paymentConfig, startPayment, handleWebhook, reconcileRazorpay, startUpiQr, upiQrInfo, answerUpiQr, ORDER_TTL_MIN, STUCK_PAYMENT_MIN };
