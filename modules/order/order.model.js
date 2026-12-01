const mongoose = require('mongoose');

/**
 * A checkout order: the paid items in a pilgrim's cart (paid camps, bus passes).
 * Prices are always computed on the server when the order is created.
 *
 *   PENDING --pay--> PROCESSING --approved--> PAID      (passes issued)
 *                               --declined--> PENDING   (try again)
 *   PENDING --15 min unpaid--> CANCELLED                (prices and places are not held forever)
 *   PROCESSING --stuck 5 min (server crashed mid-payment)--> PENDING
 */
const itemSchema = new mongoose.Schema(
    {
        // PREBOOK = 25% deposit for an event's pre-booking (refId: the event)
        // BALANCE = the remaining 75% of a pre-booking (refId: the pre-booking)
        kind: { type: String, enum: ['LODGING', 'TRANSIT', 'EVENT', 'PREBOOK', 'BALANCE'], required: true },
        refId: { type: mongoose.Schema.Types.ObjectId, required: true }, // lodging, route, public event or pre-booking
        input: mongoose.Schema.Types.Mixed, // beds, dates, guest names (lodging only)
        label: String,
        detail: String,
        amount: { type: Number, required: true, min: 0 }, // rupees
        status: { type: String, enum: ['PENDING', 'ISSUED', 'FAILED'], default: 'PENDING' },
        error: String,
        passId: { type: mongoose.Schema.Types.ObjectId, ref: 'Pass' },
        prebookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Prebooking' }, // PREBOOK and BALANCE items
    },
    { _id: true }
);

const orderSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        items: { type: [itemSchema], validate: [(v) => v.length > 0 && v.length <= 10, 'An order holds 1 to 10 items'] },
        total: { type: Number, required: true, min: 0 },
        currency: { type: String, default: 'INR' },
        status: { type: String, enum: ['PENDING', 'PROCESSING', 'PAID', 'CANCELLED'], default: 'PENDING' },
        payment: {
            provider: String, // 'SIMULATED' (demo), 'RAZORPAY' or 'NONE' (₹0 orders)
            gatewayOrderId: String, // Razorpay order (order_...) that Checkout was opened with
            reconciledAt: Date, // last time the sweep asked Razorpay about an unfinished payment
            method: String, // UPI | CARD | NETBANKING | WALLET
            account: String, // masked, e.g. ramesh@okaxis or **** 4242
            reference: String,
            paidAt: Date,
            lastError: String,
            refundReference: String, // gateway reference of the refund for items that could not be issued
            refundPending: Boolean, // the refund call failed; staff or a retry must send it
            refundPendingAmount: Number, // how much of `refunded` is still owed (pass cancellations refund themselves)
            refundLeaseUntil: Date,
            qrTokenHash: String, // test-mode UPI QR: sha256 of the token in the QR link (the token itself is never stored)
            qrExpiresAt: Date,
            refundKey: String, // idempotency key of the owed refund: the same on every retry, new when the amount changes // one retry at a time: set while a refund call is in flight
        },
        refunded: { type: Number, default: 0 }, // items that could not be issued after payment
        expiresAt: Date, // unpaid orders lapse after ORDER_TTL_MIN (order.service.js)
        processingAt: Date, // when the current payment attempt started
    },
    { timestamps: true }
);

orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ status: 1, 'payment.paidAt': -1 }); // analytics: revenue per day
orderSchema.index({ status: 1, expiresAt: 1 }); // expiry sweep
orderSchema.index({ 'payment.gatewayOrderId': 1 }, { sparse: true }); // Razorpay webhooks find their order

module.exports = mongoose.model('Order', orderSchema);
