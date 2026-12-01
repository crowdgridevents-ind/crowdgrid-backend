const mongoose = require('mongoose');

/**
 * A pre-booking for a paid public event: seats held before tickets go on sale.
 * Pre-booking runs from 60 to 45 days before the event starts (prebook.service.js).
 *
 *   HELD       25% deposit paid, seats counted in the event's attendeesCount, no entry QR yet
 *   CONFIRMED  the remaining 75% was paid after booking opened; passId is the entry ticket
 *   LAPSED     the rest was not paid within the window: seats released, deposit kept
 *   CANCELLED  cancelled by the pre-booker: seats released; the deposit is refunded only if
 *              this happened more than 45 days before the event (refund.amount says how much)
 *
 * Prices are copied in when the deposit is paid, so a later change to the event's ticket
 * price does not change what this pre-booker owes.
 */
const prebookingSchema = new mongoose.Schema(
    {
        eventId: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        people: { type: Number, required: true, min: 1, max: 5 },
        ticketPrice: { type: Number, required: true, min: 0 }, // rupees per ticket when pre-booked
        total: { type: Number, required: true, min: 0 },
        deposit: { type: Number, required: true, min: 0 }, // paid up front; refunded only on a cancel before the 45-day mark
        balance: { type: Number, required: true, min: 0 }, // due once booking opens
        status: { type: String, enum: ['HELD', 'CONFIRMED', 'LAPSED', 'CANCELLED'], default: 'HELD' },
        // PREBOOK:<event>:<user>:<n>, unique, so two pre-bookings sent at once cannot both take slot n
        slotKey: { type: String, required: true, unique: true },
        depositOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
        balanceOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
        passId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pass' },
        confirmedAt: Date,
        lapsedAt: Date,
        cancelledAt: Date,
        // Written in the same update that cancels; reference is added once the gateway has paid it out
        refund: {
            _id: false,
            amount: Number,
            reference: String,
            pending: Boolean, // the gateway refused; the order sweep retries it
            leaseUntil: Date, // one sender at a time
        },
    },
    { timestamps: true }
);

prebookingSchema.index({ eventId: 1, userId: 1 });
prebookingSchema.index({ status: 1, eventId: 1 }); // the lapse sweep and host counts
prebookingSchema.index({ 'refund.pending': 1 }, { sparse: true }); // refund retries

module.exports = mongoose.models.Prebooking || mongoose.model('Prebooking', prebookingSchema);
