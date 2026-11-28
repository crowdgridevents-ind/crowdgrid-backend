/**
 * Pre-booking for paid public events.
 *
 * A host can give an event a "booking opens" date (event.bookingOpensAt). Until then:
 *   - tickets cannot be bought outright;
 *   - an account can pre-book up to PREBOOK_MAX tickets, paying DEPOSIT_SHARE (25%) now.
 *     The seats are held at once (counted in attendeesCount), but no entry QR is issued.
 * From the opening date:
 *   - normal ticket sales start;
 *   - pre-bookers have PAY_WINDOW_HOURS (48 h) to pay the rest, which issues the entry ticket;
 *   - after that, unpaid pre-bookings lapse: the seats go back on sale and the deposit is kept.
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
const HOUR = 3600 * 1000;

const istDate = (d) =>
    new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** 'PREBOOK' before the event's opening date, otherwise 'OPEN' (also when it has no opening date). */
const phaseOf = (event, now = new Date()) => (event.bookingOpensAt && now < new Date(event.bookingOpensAt) ? 'PREBOOK' : 'OPEN');

/** When the remaining 75% must be paid by (null for events without pre-booking). */
const balanceDueAt = (event) => (event.bookingOpensAt ? new Date(new Date(event.bookingOpensAt).getTime() + PAY_WINDOW_HOURS * HOUR) : null);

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

/** Tickets this account has pre-booked for the event (every pre-booking counts, whatever happened to it). */
const myPrebooked = async (eventId, userId) => {
    const list = await Prebooking.find({ eventId, userId }).select('people').lean();
    const held = list.reduce((n, p) => n + p.people, 0);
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
    if (!event.bookingOpensAt) throw badRequest('This event does not take pre-bookings');
    if (phaseOf(event, now) !== 'PREBOOK') throw badRequest('Pre-booking has closed: tickets are on sale now');
    if (!(event.ticketPrice > 0)) throw badRequest('Pre-booking is only for paid events');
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
        detail: `${people} ${people === 1 ? 'ticket' : 'tickets'} - 25% now; ₹${s.balance} due when booking opens on ${istDate(event.bookingOpensAt)}`,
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
    if (!event || event.status !== 'ACTIVE' || event.endDate < now) return 'This event is no longer running';
    if (phaseOf(event, now) === 'PREBOOK') return `You can pay the rest once booking opens on ${istDate(event.bookingOpensAt)}`;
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
    const cutoff = new Date(now.getTime() - PAY_WINDOW_HOURS * HOUR);
    const due = await Event.find({ _id: { $in: eventIds }, bookingOpensAt: { $lte: cutoff } }, '_id title').lean();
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
    const events = await Event.find({ _id: { $in: [...new Set(list.map((p) => String(p.eventId)))] } }, 'title slug venue city startDate endDate bookingOpensAt status').lean();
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
            bookingOpensAt: event?.bookingOpensAt,
            balanceDueAt: event ? balanceDueAt(event) : null,
            canPayBalance: p.status === 'HELD' && !why,
            waitingReason: why,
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
                // deposits not yet part of a full ticket (held, or kept after a lapse)
                openDeposits: { $sum: { $cond: [{ $ne: ['$status', 'CONFIRMED'] }, '$deposit', 0] } },
            },
        },
    ]);
    return new Map(rows.map((r) => [String(r._id), r]));
};

/**
 * Host form: checks the "booking opens" date. It is only for paid public events, must be in the
 * future, and must leave the 48-hour payment window before the event starts.
 */
const validateOpening = (value, { ticketPrice, startDate }, now = new Date()) => {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) throw badRequest('Choose a valid "booking opens" date and time');
    if (!(Number(ticketPrice) > 0)) throw badRequest('Pre-booking is only for paid events: set a ticket price or remove the booking opening date');
    if (at <= now) throw badRequest('The booking opening date must be in the future');
    if (at.getTime() + PAY_WINDOW_HOURS * HOUR > new Date(startDate).getTime()) {
        throw badRequest(`Booking must open at least ${PAY_WINDOW_HOURS} hours before the event starts, so pre-bookers have time to pay the rest`);
    }
    return at;
};

const hasAny = (eventId) => Prebooking.exists({ eventId });

module.exports = {
    PREBOOK_MAX,
    DEPOSIT_SHARE,
    PAY_WINDOW_HOURS,
    phaseOf,
    balanceDueAt,
    split,
    quote,
    create,
    balanceQuote,
    confirm,
    lapseDue,
    mine,
    myCount,
    statsFor,
    validateOpening,
    hasAny,
    istDate,
};
