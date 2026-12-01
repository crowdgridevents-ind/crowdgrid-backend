const crypto = require('crypto');
const rzp = require('./razorpay');
const { HttpError } = require('../../utils/httpError');

/**
 * Payment gateway layer.
 *
 * CrowdGrid ships with a SIMULATED gateway so the whole book -> pay -> QR flow
 * can be demonstrated without real money. To go live, add a provider with the
 * same charge() signature (e.g. Razorpay: create an order, verify the payment
 * signature with the key secret) and select it with PAYMENT_PROVIDER.
 *
 * Test inputs for the demo:
 *   UPI  : any id like name@okaxis succeeds;  fail@upi is declined
 *   Card : any valid 16-digit number succeeds; 4000 0000 0000 0002 is declined
 */
const UPI_RE = /^[a-z0-9._-]{2,64}@[a-z]{2,32}$/i;

const luhnOk = (num) => {
    let sum = 0;
    let dbl = false;
    for (let i = num.length - 1; i >= 0; i--) {
        let d = Number(num[i]);
        if (dbl) {
            d *= 2;
            if (d > 9) d -= 9;
        }
        sum += d;
        dbl = !dbl;
    }
    return sum % 10 === 0;
};

const fail = (message) => ({ ok: false, message });

const simulated = {
    name: 'SIMULATED',
    async charge({ amount, method, upiId, cardNumber, expiry, cvv }) {
        if (!(amount > 0)) return fail('Nothing to pay');
        // A short pause, like a real gateway round trip
        await new Promise((r) => setTimeout(r, 900));

        if (method === 'UPI') {
            const id = String(upiId || '').trim().toLowerCase();
            if (!UPI_RE.test(id)) return fail('Enter a valid UPI ID, e.g. name@okaxis');
            if (id === 'fail@upi' || id === 'failure@razorpay') return fail('Payment declined by the bank (test UPI ID)');
            return { ok: true, account: id, reference: `SIMUPI${crypto.randomBytes(5).toString('hex').toUpperCase()}` };
        }
        if (method === 'CARD') {
            const num = String(cardNumber || '').replace(/\D/g, '');
            if (num.length !== 16 || !luhnOk(num)) return fail('Card number is not valid');
            const m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(String(expiry || ''));
            if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) return fail('Expiry must be MM/YY');
            const expEnd = new Date(2000 + Number(m[2]), Number(m[1]), 1);
            if (expEnd <= new Date()) return fail('This card has expired');
            if (!/^\d{3}$/.test(String(cvv || ''))) return fail('CVV must be 3 digits');
            if (num === '4000000000000002') return fail('Card declined by the bank (test card)');
            return { ok: true, account: `**** ${num.slice(-4)}`, reference: `SIMCARD${crypto.randomBytes(5).toString('hex').toUpperCase()}` };
        }
        return fail('Choose UPI or card');
    },
    async refund({ amount }) {
        return { ok: true, reference: `SIMREFUND${crypto.randomBytes(4).toString('hex').toUpperCase()}`, amount };
    },
};

/**
 * Razorpay: the customer pays in Razorpay Checkout in the browser, so there is no charge() here;
 * order.service.js creates the Razorpay order and checks the payment (startPayment, pay, webhook).
 * Refunds go back to the original payment (reference = Razorpay payment id, pay_...).
 */
const razorpay = {
    name: 'RAZORPAY',
    async charge() {
        return fail('Pay in the Razorpay window');
    },
    async refund({ amount, reference, idempotencyKey }) {
        // Orders paid before Razorpay was switched on (simulated, or ₹0) have nothing real to refund
        if (!/^pay_/.test(String(reference || ''))) return simulated.refund({ amount });
        const r = await rzp.refund(reference, amount, idempotencyKey);
        return { ok: true, reference: r.id, amount };
    },
};

const providers = { SIMULATED: simulated, RAZORPAY: razorpay };

/**
 * PAYMENT_PROVIDER picks the gateway. Left unset, Razorpay is used as soon as its keys are set,
 * otherwise the simulated demo gateway. Asking for Razorpay without keys never falls back to the
 * demo (which would hand out tickets for free): payments stop with a clear error instead.
 */
const providerName = () => (process.env.PAYMENT_PROVIDER || (rzp.configured() ? 'RAZORPAY' : 'SIMULATED')).toUpperCase();
const gateway = () => {
    const name = providerName();
    if (name === 'RAZORPAY' && !rzp.configured()) {
        throw new HttpError(503, 'Online payments are not set up yet (Razorpay keys missing). Please try again later.');
    }
    return providers[name] || simulated;
};

module.exports = { gateway, providerName, luhnOk, simulated };
