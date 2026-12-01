const mongoose = require('mongoose');
const { FoodCenter, FoodSlot, MEALS } = require('./food.model');
const Provider = require('../provider/provider.model');
const Event = require('../event/event.model');
const eventWindow = require('../../utils/eventWindow');
const { Pass } = require('../pass/pass.model');
const { issuePass, toClient } = require('../pass/pass.service');
const { istDate, istDateTime, isDateString } = require('../../utils/time');
const { badRequest, notFound, conflict } = require('../../utils/httpError');
const realtime = require('../../utils/realtime');
const v = require('../../utils/validate');

/** One token can feed a family: up to this many people per account per meal. */
const { MAX_PER_ACCOUNT } = require('../../utils/limits');
const MAX_PEOPLE_PER_TOKEN = MAX_PER_ACCOUNT; // one token feeds up to 5

/** Kitchens with their meal slots for one day (default: today, IST). */
const listCenters = async (eventId, { sector, date } = {}) => {
    if (!mongoose.isValidObjectId(eventId)) throw badRequest('Invalid event id');
    const day = isDateString(date) ? date : istDate();
    const verified = await Provider.find({ eventId, verificationStatus: 'VERIFIED' }, '_id').lean();
    const filter = { eventId, isActive: true, providerId: { $in: verified.map((p) => p._id) } };
    if (sector) filter.sector = String(sector);

    const centers = await FoodCenter.find(filter).populate('providerId', 'name').lean();
    const slots = await FoodSlot.find({ foodCenterId: { $in: centers.map((c) => c._id) }, date: day }).lean();
    const order = Object.keys(MEALS);
    return {
        date: day,
        meals: MEALS,
        centers: centers.map(({ providerId, ...c }) => ({
            ...c,
            provider: providerId,
            slots: slots
                .filter((s) => String(s.foodCenterId) === String(c._id))
                .sort((a, b) => order.indexOf(a.meal) - order.indexOf(b.meal)),
        })),
    };
};

const humanDate = (d) =>
    istDateTime(d, '12:00').toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });

const windowFor = (slot) => {
    if (process.env.PASS_TIME_WINDOWS === 'relaxed') {
        return { from: istDateTime(slot.date, '00:00'), until: istDateTime(slot.date, '23:59') };
    }
    return { from: istDateTime(slot.date, slot.startTime), until: istDateTime(slot.date, slot.endTime) };
};

/**
 * Meal token for one person or a family group (1-5 people, one QR).
 *  - quota: atomic decrement of `remaining` by the group size, only while
 *    at least that many plates are left
 *  - anti-hoarding: dedupeKey MEAL:<event>:<date>:<meal>:<user> is a UNIQUE
 *    index, so MongoDB rejects a second lunch token for the same person on the
 *    same day, at any kitchen, even if both requests arrive simultaneously.
 */
const claim = async (slotId, user, { people = 1, names = [] } = {}) => {
    const count = Number(people);
    if (!Number.isInteger(count) || count < 1 || count > MAX_PEOPLE_PER_TOKEN) {
        throw badRequest(`One token can cover 1 to ${MAX_PEOPLE_PER_TOKEN} people`);
    }
    const list = Array.isArray(names) ? names : typeof names === 'string' ? names.split(',') : [];
    if (list.some((n) => typeof n !== 'string')) throw badRequest('Names must be text');
    // keep letters, spaces and . ' - inside a name; punctuation at either end is dropped ("-Raj" -> "Raj")
    const guests = list
        .map((n) => n.replace(/[^\p{L}\p{M} .'-]/gu, '').replace(/\s+/g, ' ').replace(/^[\s.'-]+|[\s.'-]+$/g, ''))
        .filter(Boolean);
    if (guests.length > count) throw badRequest(`You entered ${guests.length} names for ${count} ${count === 1 ? 'person' : 'people'}. Enter one name per person`);
    guests.forEach((n, i) => v.text(n, `Name ${i + 1}`, { min: 2, max: 60, kind: 'name' }));
    const slot = await FoodSlot.findById(slotId).lean();
    if (!slot) throw notFound('Meal slot not found');
    const center = await FoodCenter.findById(slot.foodCenterId).lean();
    const ev = await Event.findById(slot.eventId, 'kind startDate endDate status').lean();
    const prebooked = !!ev?.startDate && istDate() < istDate(ev.startDate); // taken before the yatra starts
    // Checked before any plate is taken: a closed or removed kitchen hands out nothing
    if (!center || center.isActive === false) throw notFound('This kitchen is closed. Choose another kitchen.');
    // Only on a day of the yatra, and only while it is open (a passed meal window is checked just below)
    eventWindow.assertOpen(ev);
    eventWindow.assertDay(ev, slot.date, { allowPast: true });
    const { from, until } = windowFor(slot);
    if (new Date() > until) throw badRequest(`The ${MEALS[slot.meal].label.toLowerCase()} window is over`);

    const dedupeKey = `MEAL:${slot.eventId}:${slot.date}:${slot.meal}:${user._id}`;

    // Fast path: already holding this meal's token (the unique index still guards races)
    if (await Pass.exists({ dedupeKey })) {
        throw conflict(`You already have a ${MEALS[slot.meal].label.toLowerCase()} token for ${slot.date} (limit 1 per meal)`);
    }

    // Claim the plates from the quota atomically, outside any transaction
    const updated = await FoodSlot.findOneAndUpdate(
        { _id: slot._id, remaining: { $gte: count } },
        { $inc: { remaining: -count } },
        { returnDocument: 'after' }
    );
    if (!updated) {
        const fresh = await FoodSlot.findById(slot._id, 'remaining').lean();
        const left = fresh ? fresh.remaining : 0;
        throw conflict(
            left === 0 ? 'All tokens for this meal are taken. Try another kitchen.' : `Only ${left} plate${left > 1 ? 's' : ''} left at this kitchen for this meal`,
            { remaining: left }
        );
    }
    const menu = slot.menu?.length ? slot.menu : center.menu || [];
    try {
        const pass = await issuePass(
            {
                type: 'MEAL',
                userId: user._id,
                eventId: slot.eventId,
                providerId: center.providerId,
                refId: slot._id,
                title: `${MEALS[slot.meal].label}${count > 1 ? ` x ${count}` : ''} - ${center.name}`,
                subtitle: `${humanDate(slot.date)}, ${slot.startTime} to ${slot.endTime}${count > 1 ? ` - ${count} people` : ''}`,
                details: { kitchen: center.name, sector: center.sector, meal: slot.meal, date: slot.date, menu, diet: center.diet, people: count, guests, ...(prebooked ? { prebooked: true } : {}), ...(center.routeNode ? { routeNode: center.routeNode } : {}) },
                validFrom: from,
                validUntil: until,
                dedupeKey,
            }
        );
        realtime.notify(['public', 'control', `provider:${center.providerId}`], 'meals', { slotId: String(slot._id) });
        return { message: 'Meal token issued', remaining: updated.remaining, pass: toClient(pass) };
    } catch (err) {
        await FoodSlot.updateOne({ _id: slot._id }, { $inc: { remaining: count } });
        if (err.code === 11000) {
            throw conflict(`You already have a ${MEALS[slot.meal].label.toLowerCase()} token for ${slot.date} (limit 1 per meal)`);
        }
        throw err;
    }
};

module.exports = { listCenters, claim, MAX_PEOPLE_PER_TOKEN };
