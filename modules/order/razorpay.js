/**
 * Razorpay client (REST API over HTTPS, no SDK needed).
 *
 * Settings (Render > Environment):
 *   RAZORPAY_KEY_ID          rzp_test_... or rzp_live_...   (also sent to the browser for Checkout)
 *   RAZORPAY_KEY_SECRET      never leaves the server
 *   RAZORPAY_WEBHOOK_SECRET  the secret typed in Razorpay Dashboard > Webhooks (not the key secret)
 *
 * Amounts in the app are rupees; Razorpay works in paise (₹1 = 100).
 * Docs: https://razorpay.com/docs/payments/server-integration/nodejs/integration-steps/
 */
const crypto = require('crypto');
const { HttpError } = require('../../utils/httpError');

const BASE = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 15000;

const keys = () => ({
    id: process.env.RAZORPAY_KEY_ID || '',
    secret: process.env.RAZORPAY_KEY_SECRET || '',
    webhook: process.env.RAZORPAY_WEBHOOK_SECRET || '',
});
const configured = () => Boolean(keys().id && keys().secret);
const keyId = () => keys().id;
const isTestMode = () => keys().id.startsWith('rzp_test_');

const paise = (rupees) => Math.round(Number(rupees) * 100);

// An HttpError, so the API passes Razorpay's message on instead of a generic "something went wrong"
class RazorpayError extends HttpError {
    constructor(message, status, code) {
        super(status >= 500 ? status : 502, message);
        this.code = code;
    }
}

const call = async (method, path, body, extraHeaders = {}) => {
    const { id, secret } = keys();
    if (!id || !secret) throw new RazorpayError('Razorpay keys are not set on the server', 503);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
        const res = await fetch(`${BASE}${path}`, {
            method,
            headers: {
                Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
                'Content-Type': 'application/json',
                ...extraHeaders,
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: ctrl.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new RazorpayError(data?.error?.description || `Razorpay answered ${res.status}`, res.status, data?.error?.code);
        return data;
    } catch (err) {
        if (err.name === 'AbortError') throw new RazorpayError('Razorpay did not answer in time. Please try again.', 504);
        if (err instanceof RazorpayError) throw err;
        throw new RazorpayError('Could not reach Razorpay. Please try again.', 502); // DNS, TLS or network failure
    } finally {
        clearTimeout(timer);
    }
};

/** A Razorpay order for one CrowdGrid order; Checkout is opened with its id. */
const createOrder = ({ amount, receipt, notes }) =>
    call('POST', '/orders', { amount: paise(amount), currency: 'INR', receipt: String(receipt).slice(0, 40), notes });

/** One payment, with the card's last 4 digits when it was a card. */
const fetchPayment = (paymentId) => call('GET', `/payments/${encodeURIComponent(paymentId)}?expand[]=card`);

/** Every payment attempt made against a Razorpay order (failed ones too). */
const orderPayments = async (gatewayOrderId) => (await call('GET', `/orders/${encodeURIComponent(gatewayOrderId)}/payments`)).items || [];

/** Only needed when automatic capture is off in the Dashboard: an authorised payment must be captured to be kept. */
const capture = (paymentId, amount) => call('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, { amount: paise(amount), currency: 'INR' });

/**
 * Refunds part or all of a payment. The idempotency key (the same on every retry) makes sure a
 * retried refund is never paid out twice; Razorpay wants at least 10 characters, so it is hashed.
 */
const refund = (paymentId, amount, idempotencyKey) =>
    call(
        'POST',
        `/payments/${encodeURIComponent(paymentId)}/refund`,
        { amount: paise(amount), speed: 'normal' },
        idempotencyKey ? { 'X-Refund-Idempotency': crypto.createHash('sha256').update(String(idempotencyKey)).digest('hex').slice(0, 40) } : {}
    );

const hmac = (secret, message) => crypto.createHmac('sha256', secret).update(message).digest('hex');
const sameText = (a, b) => {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b || ''));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Checkout's success callback is only trusted if its signature checks out:
 * HMAC-SHA256 of "<our razorpay order id>|<payment id>" with the key secret.
 */
const verifyCheckout = ({ gatewayOrderId, paymentId, signature }) =>
    Boolean(gatewayOrderId && paymentId && signature) && sameText(hmac(keys().secret, `${gatewayOrderId}|${paymentId}`), signature);

/** Webhooks: HMAC-SHA256 of the raw request body with the webhook secret, sent as X-Razorpay-Signature. */
const verifyWebhook = (rawBody, signature) => Boolean(keys().webhook) && sameText(hmac(keys().webhook, rawBody), signature);

/** How a payment was made, for receipts: method and a masked account. */
const describe = (p) => {
    const method = { upi: 'UPI', card: 'CARD', netbanking: 'NETBANKING', wallet: 'WALLET' }[p.method] || String(p.method || '').toUpperCase();
    const account = p.vpa || (p.card?.last4 ? `**** ${p.card.last4}` : p.bank || p.wallet || method);
    return { method, account };
};

module.exports = {
    configured,
    keyId,
    isTestMode,
    paise,
    createOrder,
    fetchPayment,
    orderPayments,
    capture,
    refund,
    verifyCheckout,
    verifyWebhook,
    describe,
    RazorpayError,
};
