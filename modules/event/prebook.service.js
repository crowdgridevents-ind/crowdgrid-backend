/**
 * Pre-booking for paid public events. Every paid public event follows the same calendar,
 * counted back from its start date (no host setting):
 *
 *   more than 60 days before   nothing on sale yet ("SOON")
 *   60 to 45 days before       pre-booking only ("PREBOOK"): an account can pre-book up to
 *                              PREBOOK_MAX tickets, paying DEPOSIT_SHARE (25%) now. The seats are
 *                              held at once (counted in attendeesCount), but no entry QR is issued.
 *   from 45 days before        normal ticket sales ("OPEN"); pre-bookers have PAY_WINDOW_HOURS
 *                              (48 h) to pay the other 75%, which issues the entry ticket. After
 *                              that, unpaid pre-bookings lapse: seats go back on sale, deposit kept.
 *
 * Cancelling a pre-booking:
 *   more than 45 days before the event   the 25% deposit is refunded in full
 *   45 days or less before               no refund (the seats are still released)
 *
 * Both payments go through /api/orders like any other purchase (cart items PREBOOK and BALANCE).
 */
const mongoose = require('mongoose');
const Event = require('./event.model');
const Prebooking = require('./prebook.model');
const { issuePass, toClient } = require('../pass/pass.service');
const audit = require('../audit/audit.service');
const realtime = require('../../utils/realtime');
const { badRequest, conflict, notFound } = require('../../utils/httpError');

const PREBOOK_MAX = 5; // tickets one account can pre-book per event
const DEPOSIT_SHARE = 0.25;
const PAY_WINDOW_HOURS = 48;
const PREBOOK_OPENS_DAYS = 60; // pre-booking opens this many days before the event starts
const SALE_OPENS_DAYS = 45; // tickets go on sale, and the deposit stops being refundable
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const istDate = (d) =>
    new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Every paid public event takes pre-bookings; free events and other kinds do not. */
const takesPrebooking = (event) => Boolean(event) && event.kind === 'PUBLIC' && Number(event.ticketPrice) > 0 && Boolean(event.startDate);

const daysBefore = (event, days) => (takesPrebooking(event) ? new Date(new Date(event.startDate).getTime() - days * DAY) : null);
/** Pre-booking opens 60 days before the event starts. */
const prebookOpensAt = (event) => daysBefore(event, PREBOOK_OPENS_DAYS);
/** Tickets go on sale 45 days before; this is also the last moment a deposit is refunded on cancel. */
const bookingOpensAt = (event) => daysBefore(event, SALE_OPENS_DAYS);
const refundableUntil = bookingOpensAt;

/** 'SOON' before pre-booking opens, 'PREBOOK' from 60 to 45 days out, otherwise 'OPEN' (also for free events). */
const phaseOf = (event, now = new Date()) => {
    if (!takesPrebooking(event)) return 'OPEN';
    if (now < prebookOpensAt(event)) return 'SOON';
    if (now < bookingOpensAt(event)) return 'PREBOOK';
    return 'OPEN';
};

/** When the remaining 75% must be paid by (null for events without pre-booking). */
const balanceDueAt = (event) => {
    const opens = bookingOpensAt(event);
    return opens ? new Date(opens.getTime() + PAY_WINDOW_HOURS * HOUR) : null;
};

/** Deposit back if a HELD pre-booking is cancelled at `now`: all of it before the 45-day mark, nothing after. */
const cancelRefund = (p, event, now = new Date()) => {
    const until = refundableUntil(event);
    return until && now < until ? p.deposit : 0;
};

/** The event as the app sees it: the computed dates added, so every screen reads one rule. */
const withWindow = (event) => {
    if (!event || event.kind !== 'PUBLIC') return event;
    const { bookingOpensAt: _stored, ...rest } = event; // an old host-set date no longer applies
    if (!takesPrebooking(event)) return rest;
    return { ...rest, prebookOpensAt: prebookOpensAt(event), bookingOpensAt: bookingOpensAt(event), bookingPhase: phaseOf(event) };
};

/** Deposit rounded up to the rupee; the balance is the rest, so the two always add up to the full price. */
const split = (ticketPrice, people) => {
    const total = (ticketPrice || 0) * people;
    const deposit = Math.ceil(total * DEPOSIT_SHARE);
    return { total, deposit, balance: total - deposit };
};

const preSize = (value) => {
    const n = value === undefined || value === null || value === '' ? 1 : Number(value);
    if (!Number.isInteger(n) || n < 1 || n > PREBOOK_MAX) throw badRequest(`You can pre-book 1 to ${PREBOOK_MAX} tickets per account`);
    return n;
};

/** Tickets this account has pre-booked for the event (cancelled pre-bookings free their share of the limit). */
const myPrebooked = async (eventId, userId) => {
    const list = await Prebooking.find({ eventId, userId }).select('people status').lean();
    const held = list.filter((p) => p.status !== 'CANCELLED').reduce((n, p) => n + p.people, 0);
    return { held, slots: list.length, left: Math.max(0, PREBOOK_MAX - held) };
};
const limitMessage = (held) =>
    held >= PREBOOK_MAX
        ? `You have already pre-booked ${PREBOOK_MAX} tickets for this event, the most one account can pre-book`
        : `You have pre-booked ${held} ${held === 1 ? 'ticket' : 'tickets'}; you can pre-book ${PREBOOK_MAX - held} more for this event`;

const findPublic = async (eventId) => {
    if (!mongoose.isValidObjectId(eventId)) throw notFound('Event not found');
    const event = await Event.findById(eventId);
    if (!event) throw notFound('Event not found');
    return event;
};

/** Checks that pre-booking is possible right now for `people` on this account; throws a clear reason if not. */
const assertCanPrebook = async (event, user, people, now = new Date(), alsoInCart = 0) => {
    if (event.kind !== 'PUBLIC' || event.status !== 'ACTIVE') throw badRequest('Pre-booking is only for public events');
    if (event.endDate < now) throw badRequest('This event has already ended');
    if (!takesPrebooking(event)) throw badRequest('Pre-booking is only for paid events');
    const phase = phaseOf(event, now);
    if (phase === 'SOON') throw badRequest(`Pre-booking opens on ${istDate(prebookOpensAt(event))}, 60 days before the event`);
    if (phase !== 'PREBOOK') throw badRequest('Pre-booking has closed: tickets are on sale now');
    const left = event.capacity - (event.attendeesCount || 0);
    if (left <= 0) throw conflict('Sorry, this event is full');
    if (people + alsoInCart > left) throw conflict(`Only ${left} ${left === 1 ? 'place is' : 'places are'} left`);
    if (user) {
        const mine = await myPrebooked(event._id, user._id);
        if (people + alsoInCart > mine.left) {
            throw conflict(
                alsoInCart
                    ? `You can pre-book ${mine.left} more ${mine.left === 1 ? 'ticket' : 'tickets'} for this event, and ${alsoInCart} ${alsoInCart === 1 ? 'is' : 'are'} already in your cart`
                    : limitMessage(mine.held)
            );
        }
    }
};

/** Cart price for a pre-booking: the 25% deposit. `alsoInCart` = tickets for this event earlier in the same cart. */
const quote = async (eventId, user, rawPeople, { alsoInCart = 0 } = {}) => {
    const people = preSize(rawPeople);
    const event = await findPublic(eventId);
    await assertCanPrebook(event, user, people, new Date(), alsoInCart);
    const s = split(event.ticketPrice, people);
    return {
        event,
        people,
        label: `${event.title} (pre-booking)`,
        detail: `${people} ${people === 1 ? 'ticket' : 'tickets'} - 25% now, refundable if you cancel before ${istDate(refundableUntil(event))}; ₹${s.balance} due when booking opens`,
        amount: s.deposit,
    };
};

/**
 * After the deposit is paid: holds the seats and records the pre-booking.
 * The seat claim is atomic (attendeesCount + people <= capacity), like a normal ticket.
 */
const create = async (eventId, user, { people: rawPeople, paidByOrder }) => {
    const people = preSize(rawPeople);
    const event = await findPublic(eventId);
    await assertCanPrebook(event, user, people);
    const s = split(event.ticketPrice, people);
    // The deposit was priced when the order was made; if the host changed the price since, do not guess
    if (paidByOrder && paidByOrder.amount !== s.deposit) throw conflict('The ticket price changed after you checked out. Your payment will be refunded; please pre-book again.');
    const mine = await myPrebooked(event._id, user._id);

    const claimed = await Event.findOneAndUpdate(
        { _id: event._id, $expr: { $lte: [{ $add: [{ $ifNull: ['$attendeesCount', 0] }, people] }, '$capacity'] } },
        { $inc: { attendeesCount: people } },
        { returnDocument: 'after' }
    );
    if (!claimed) throw conflict(people > 1 ? `Not enough places left for ${people} people` : 'Sorry, this event is full');
    try {
        const prebooking = await Prebooking.create({
            eventId: event._id,
            userId: user._id,
            people,
            ticketPrice: event.ticketPrice,
            ...s,
            slotKey: `PREBOOK:${event._id}:${user._id}:${mine.slots + 1}`,
            depositOrderId: paidByOrder?._id,
        });
        realtime.notify(['public', 'control'], 'tickets', { eventId: String(event._id) });
        return { message: `Pre-booked ${people} ${people === 1 ? 'ticket' : 'tickets'}`, prebooking: prebooking.toObject() };
    } catch (err) {
        await Event.updateOne({ _id: event._id }, { $inc: { attendeesCount: -people } });
        if (err.code === 11000) throw conflict('Another pre-booking for this event is in progress on your account. Please try again.');
        throw err;
    }
};

const findMine = async (prebookingId, user) => {
    if (!mongoose.isValidObjectId(prebookingId)) throw notFound('Pre-booking not found');
    const p = await Prebooking.findOne({ _id: prebookingId, userId: user._id });
    if (!p) throw notFound('Pre-booking not found');
    return p;
};

/** Why the rest cannot be paid right now, or null if it can. */
const balanceBlocker = (p, event, now = new Date()) => {
    if (p.status === 'CONFIRMED') return 'These tickets are already paid in full';
    if (p.status === 'LAPSED') return 'This pre-booking lapsed because the rest was not paid in time';
    if (p.status === 'CANCELLED') return 'This pre-booking was cancelled';
    if (!event || event.status !== 'ACTIVE' || event.endDate < now) return 'This event is no longer running';
    if (phaseOf(event, now) !== 'OPEN') return `You can pay the rest once booking opens on ${istDate(bookingOpensAt(event))}`;
    const due = balanceDueAt(event);
    if (due && now >= due) return 'The time to pay the rest has passed';
    return null;
};

/** Cart price for the remaining 75% of a pre-booking. */
const balanceQuote = async (prebookingId, user) => {
    const p = await findMine(prebookingId, user);
    const event = await Event.findById(p.eventId);
    const why = balanceBlocker(p, event);
    if (why) throw badRequest(why);
    return {
        prebooking: p,
        label: `${event.title} (rest of pre-booking)`,
        detail: `${p.people} ${p.people === 1 ? 'ticket' : 'tickets'} - 75% remaining; pay by ${istDate(balanceDueAt(event))}`,
        amount: p.balance,
    };
};

/**
 * After the rest is paid: HELD -> CONFIRMED (atomic, so it cannot race the lapse sweep) and
 * the entry ticket is issued. The seats were already counted when the deposit was paid.
 */
const confirm = async (prebookingId, user, { paidByOrder }) => {
    const p = await findMine(prebookingId, user);
    const event = await Event.findById(p.eventId);
    const why = balanceBlocker(p, event);
    if (why) throw badRequest(why);
    if (paidByOrder && paidByOrder.amount !== p.balance) throw conflict('The amount paid does not match what is due. Your payment will be refunded.');
    const locked = await Prebooking.findOneAndUpdate(
        { _id: p._id, userId: user._id, status: 'HELD' },
        { $set: { status: 'CONFIRMED', confirmedAt: new Date(), balanceOrderId: paidByOrder?._id } },
        { returnDocument: 'after' }
    );
    if (!locked) throw conflict('This pre-booking was already paid or has lapsed');
    try {
        const pass = await issuePass({
            type: 'PUBLIC',
            userId: user._id,
            eventId: event._id,
            refId: event._id,
            title: event.title,
            subtitle: `${event.venue}, ${event.city} - Entry ticket`,
            details: {
                venue: event.venue,
                address: event.address,
                city: event.city,
                startsAt: event.startDate,
                people: locked.people,
                // Only the 75% counts as refundable if the ticket is cancelled later; the deposit is kept
                paid: locked.balance,
                deposit: locked.deposit,
                prebookingId: String(locked._id),
                ...(paidByOrder ? { orderId: String(paidByOrder._id) } : {}),
            },
            validFrom: new Date(event.startDate.getTime() - 1 * HOUR), // gates open an hour before
            validUntil: event.endDate,
            dedupeKey: `PREBOOK:${locked._id}`,
        });
        await Prebooking.updateOne({ _id: locked._id }, { $set: { passId: pass._id } });
        realtime.notify(['public', 'control'], 'tickets', { eventId: String(event._id) });
        return { message: 'Your pre-booked tickets are confirmed', pass: toClient(pass) };
    } catch (err) {
        await Prebooking.updateOne({ _id: locked._id, status: 'CONFIRMED' }, { $set: { status: 'HELD' }, $unset: { confirmedAt: 1, balanceOrderId: 1 } });
        throw err;
    }
};

/**
 * Housekeeping (run with the order sweep every 5 minutes): pre-bookings still HELD once the
 * 48-hour window after opening has passed lapse. Their seats go back on sale; the deposit is kept.
 */
const lapseDue = async (now = new Date()) => {
    const eventIds = await Prebooking.distinct('eventId', { status: 'HELD' });
    if (!eventIds.length) return 0;
    // Payment window closed: opening (start - 45 days) + 48 h <= now, i.e. start <= now + 45 days - 48 h
    const cutoff = new Date(now.getTime() + SALE_OPENS_DAYS * DAY - PAY_WINDOW_HOURS * HOUR);
    const due = await Event.find({ _id: { $in: eventIds }, startDate: { $lte: cutoff } }, '_id title').lean();
    let lapsed = 0;
    for (const event of due) {
        const held = await Prebooking.find({ eventId: event._id, status: 'HELD' }, '_id people').lean();
        for (const { _id, people } of held) {
            // One flip per pre-booking: if the pre-booker paid at this very moment, only one side wins
            const flipped = await Prebooking.updateOne({ _id, status: 'HELD' }, { $set: { status: 'LAPSED', lapsedAt: now } });
            if (!flipped.modifiedCount) continue;
            await Event.updateOne({ _id: event._id, attendeesCount: { $gte: people } }, { $inc: { attendeesCount: -people } });
            lapsed += 1;
        }
        realtime.notify(['public', 'control'], 'tickets', { eventId: String(event._id) });
        audit.record({ actor: null, action: 'PREBOOKINGS_LAPSED', targetType: 'Event', targetId: event._id, summary: `Unpaid pre-bookings for "${event.title}" lapsed; seats released` });
    }
    return lapsed;
};

/** The account's pre-bookings, newest first, with what can be done with each. */
const mine = async (user, now = new Date()) => {
    const list = await Prebooking.find({ userId: user._id }).sort({ createdAt: -1 }).limit(50).lean();
    const events = await Event.find({ _id: { $in: [...new Set(list.map((p) => String(p.eventId)))] } }, 'title slug kind ticketPrice venue city startDate endDate status').lean();
    const byId = new Map(events.map((e) => [String(e._id), e]));
    return list.map((p) => {
        const event = byId.get(String(p.eventId));
        const why = p.status === 'HELD' ? balanceBlocker(p, event, now) : null;
        return {
            _id: p._id,
            event: event && { _id: event._id, title: event.title, slug: event.slug, venue: event.venue, city: event.city, startDate: event.startDate },
            people: p.people,
            total: p.total,
            deposit: p.deposit,
            balance: p.balance,
            status: p.status,
            bookingOpensAt: event ? bookingOpensAt(event) : null,
            balanceDueAt: event ? balanceDueAt(event) : null,
            refundableUntil: event ? refundableUntil(event) : null,
            canPayBalance: p.status === 'HELD' && !why,
            waitingReason: why,
            canCancel: p.status === 'HELD' && Boolean(event) && now < new Date(event.startDate),
            refundIfCancelled: p.status === 'HELD' && event ? cancelRefund(p, event, now) : 0,
            refunded: p.status === 'CANCELLED' ? p.refund?.amount || 0 : 0,
            cancelledAt: p.cancelledAt,
            passId: p.passId,
            createdAt: p.createdAt,
        };
    });
};

/** For an event page: the account's pre-booked count and limit. */
const myCount = async (eventId, user) => {
    const event = await findPublic(eventId);
    const m = await myPrebooked(event._id, user._id);
    return { held: m.held, left: m.left, max: PREBOOK_MAX };
};

/** Per-event figures for the host dashboard. */
const statsFor = async (eventIds) => {
    const rows = await Prebooking.aggregate([
        { $match: { eventId: { $in: eventIds } } },
        {
            $group: {
                _id: '$eventId',
                held: { $sum: { $cond: [{ $eq: ['$status', 'HELD'] }, '$people', 0] } },
                confirmed: { $sum: { $cond: [{ $eq: ['$status', 'CONFIRMED'] }, '$people', 0] } },
                lapsed: { $sum: { $cond: [{ $eq: ['$status', 'LAPSED'] }, '$people', 0] } },
                cancelled: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, '$people', 0] } },
                // deposits not yet part of a full ticket (held, kept after a lapse, or kept on a late cancel)
                openDeposits: {
                    $sum: { $cond: [{ $ne: ['$status', 'CONFIRMED'] }, { $subtract: ['$deposit', { $ifNull: ['$refund.amount', 0] }] }, 0] },
                },
            },
        },
    ]);
    return new Map(rows.map((r) => [String(r._id), r]));
};

/**
 * Sends the deposit refund recorded on a cancelled pre-booking, once. Same pattern as pass
 * refunds: a lease so two senders never overlap, and the reference written when it is paid.
 */
const sendRefund = async (prebookingId) => {
    const p = await Prebooking.findOneAndUpdate(
        {
            _id: prebookingId,
            status: 'CANCELLED',
            'refund.amount': { $gt: 0 },
            'refund.reference': { $exists: false },
            $or: [{ 'refund.leaseUntil': { $exists: false } }, { 'refund.leaseUntil': { $lt: new Date() } }],
        },
        { $set: { 'refund.leaseUntil': new Date(Date.now() + 5 * 60000) } },
        { returnDocument: 'after' }
    ).lean();
    if (!p) return false;
    // Required here, not at the top: order.service requires this file
    const Order = require('../order/order.model');
    const { gateway } = require('../order/payment');
    const order = p.depositOrderId ? await Order.findById(p.depositOrderId, 'payment.reference').lean() : null;
    let r;
    try {
        r = await gateway().refund({ amount: p.refund.amount, reference: order?.payment?.reference, idempotencyKey: `prebook-refund:${p._id}` });
    } catch (err) {
        await Prebooking.updateOne({ _id: p._id }, { $set: { 'refund.pending': true }, $unset: { 'refund.leaseUntil': 1 } }).catch(() => {});
        throw err;
    }
    const marked = await Prebooking.updateOne(
        { _id: p._id, 'refund.reference': { $exists: false } },
        { $set: { 'refund.reference': r.reference }, $unset: { 'refund.pending': 1, 'refund.leaseUntil': 1 } }
    );
    if (marked.modifiedCount && p.depositOrderId) await Order.updateOne({ _id: p.depositOrderId }, { $inc: { refunded: p.refund.amount } });
    return true;
};

/** Retries deposit refunds the gateway refused earlier (called by the order sweep). */
const retryRefunds = async () => {
    let sent = 0;
    for (const p of await Prebooking.find({ 'refund.pending': true }, '_id').limit(50).lean()) {
        try {
            if (await sendRefund(p._id)) sent += 1;
        } catch (e) {
            console.error(`[prebook] refund retry for ${p._id} failed: ${e.message}`);
        }
    }
    return sent;
};

/**
 * Cancels a pre-booking that is still HELD (a paid-in-full one is cancelled as a ticket from
 * the passbook). The seats go back on sale. Before the 45-day mark the 25% deposit is refunded;
 * from then on it is kept.
 */
const cancel = async (prebookingId, user, now = new Date()) => {
    const p = await findMine(prebookingId, user);
    if (p.status === 'CONFIRMED') throw badRequest('These tickets are paid in full: cancel the ticket from your passbook instead');
    if (p.status === 'LAPSED') throw badRequest('This pre-booking has already lapsed');
    if (p.status === 'CANCELLED') throw badRequest('This pre-booking is already cancelled');
    const event = await Event.findById(p.eventId);
    if (!event || now >= new Date(event.startDate)) throw badRequest('This event has already started');
    const amount = cancelRefund(p, event, now);
    // One flip: a cancel cannot race a balance payment or the lapse sweep
    const locked = await Prebooking.findOneAndUpdate(
        { _id: p._id, userId: user._id, status: 'HELD' },
        { $set: { status: 'CANCELLED', cancelledAt: now, refund: { amount } } },
        { returnDocument: 'after' }
    );
    if (!locked) throw conflict('This pre-booking was just paid or has lapsed');
    await Event.updateOne({ _id: event._id, attendeesCount: { $gte: locked.people } }, { $inc: { attendeesCount: -locked.people } });
    realtime.notify(['public', 'control'], 'tickets', { eventId: String(event._id) });
    audit.record({
        actor: user,
        action: 'PREBOOKING_CANCELLED',
        targetType: 'Event',
        targetId: event._id,
        summary: `${user.name} cancelled a pre-booking of ${locked.people} for "${event.title}"${amount ? `, ₹${amount} deposit refunded` : ', deposit kept'}`,
    });
    let pending = false;
    if (amount > 0) {
        try {
            await sendRefund(locked._id);
        } catch (err) {
            pending = true; // marked pending; the sweep sends it
            console.error(`[prebook] refund for ${locked._id} failed: ${err.message}`);
        }
    }
    return {
        message: amount
            ? `Pre-booking cancelled. Your ₹${amount} deposit ${pending ? 'will be refunded shortly' : 'is being refunded'}.`
            : 'Pre-booking cancelled. The deposit is not refunded within 45 days of the event.',
        refund: amount,
        pending,
    };
};

/** Any pre-booking still holding seats or paid in full (cancelled and lapsed ones do not count). */
const hasAny = (eventId) => Prebooking.exists({ eventId, status: { $in: ['HELD', 'CONFIRMED'] } });

module.exports = {
    PREBOOK_MAX,
    DEPOSIT_SHARE,
    PAY_WINDOW_HOURS,
    PREBOOK_OPENS_DAYS,
    SALE_OPENS_DAYS,
    takesPrebooking,
    prebookOpensAt,
    bookingOpensAt,
    refundableUntil,
    phaseOf,
    balanceDueAt,
    cancelRefund,
    withWindow,
    split,
    quote,
    create,
    balanceQuote,
    confirm,
    cancel,
    retryRefunds,
    lapseDue,
    mine,
    myCount,
    statsFor,
    hasAny,
    istDate,
};
