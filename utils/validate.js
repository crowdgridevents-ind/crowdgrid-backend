/**
 * Shared input rules for every form. The frontend mirrors these in
 * crowdgrid-frontend/src/lib/validate.js, so a field is checked the same way
 * in the browser (instant feedback) and here (so the rule cannot be bypassed).
 */
const { badRequest } = require('./httpError');
const { phoneError, digits, DEFAULT_CC } = require('./phone');
const { textQualityError } = require('./textQuality');

/** Allowed characters per kind of text field. */
const KINDS = {
    // People and city names: letters in any script, spaces, . ' -
    name: { re: /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u, hint: "letters, spaces and . ' - only" },
    // Venues, addresses, organisations: letters, digits and common punctuation
    place: { re: /^[\p{L}\p{M}\d][\p{L}\p{M}\d .,'&()/#:-]*$/u, hint: 'letters, numbers, spaces and , . - / # & ( ) only' },
    // Registration numbers and similar codes
    code: { re: /^[A-Za-z0-9][A-Za-z0-9 ./-]*$/, hint: 'letters, numbers and / . - only' },
    // Free text (titles, descriptions): anything printable, no control characters
    // Free text (titles, descriptions): anything printable, plus line breaks and tabs in multi-line boxes
    text: { re: /^(?:[^\p{Cc}]|[\t\n\r])*$/su, hint: 'no control characters' },
};

/** Field limits, one place for every form (keep in sync with the frontend). */
const LIMITS = {
    personName: { min: 2, max: 80, kind: 'name', quality: 'name' },
    city: { min: 2, max: 60, kind: 'name', quality: 'name' },
    title: { min: 3, max: 100, kind: 'text', quality: 'title' },
    venue: { min: 2, max: 120, kind: 'place', quality: 'place' },
    address: { min: 5, max: 200, kind: 'place', quality: 'place' },
    orgName: { min: 2, max: 120, kind: 'place', quality: 'place' },
    campName: { min: 2, max: 120, kind: 'place', quality: 'place' },
    regNumber: { min: 2, max: 40, kind: 'code', quality: 'code' },
    shortText: { min: 0, max: 120, kind: 'text', quality: 'text' },
    longText: { min: 0, max: 500, kind: 'text', quality: 'text' },
    // rejection reasons, control-room notes and messages: real sentences
    reason: { min: 5, max: 300, kind: 'text', quality: 'text' },
    message: { min: 3, max: 280, kind: 'text', quality: 'text' },
    // short labels: a duty post, a session or menu item
    label: { min: 2, max: 80, kind: 'text', quality: 'title' },
    // SOS notes: only plain key-mashing is caught, and the alert is never blocked by it
    sosMessage: { min: 0, max: 300, kind: 'text', quality: 'lenient' },
};

/** Junk-text profile for a rule, by its kind when the rule names none. */
const QUALITY_BY_KIND = { name: 'name', place: 'place', code: 'code', text: 'text' };
const qualityOf = (r) => (r.quality === undefined ? QUALITY_BY_KIND[r.kind || 'text'] : r.quality);

const squash = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * Checks a text value. Returns the cleaned string, or undefined when the field
 * is optional and empty. Throws 400 with a readable message otherwise.
 */
const text = (value, label, rule, { required = false } = {}) => {
    const r = typeof rule === 'string' ? LIMITS[rule] : rule;
    const kind = KINDS[r.kind || 'text'];
    if (value !== undefined && value !== null && typeof value !== 'string' && typeof value !== 'number') throw badRequest(`${label} must be text`);
    const raw = value === undefined || value === null ? '' : String(value);
    // one Unicode form (NFC) so the same Devanagari word is always stored the same way;
    // free text keeps its line breaks (at most one blank line in a row), other kinds become one line
    const nfc = raw.normalize('NFC');
    const v = r.kind === 'text' ? nfc.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : squash(nfc);
    if (!v) {
        if (required) throw badRequest(`${label} is required`);
        return undefined;
    }
    if (v.length < (r.min || 0)) throw badRequest(`${label} needs at least ${r.min} characters`);
    if (v.length > r.max) throw badRequest(`${label} can be at most ${r.max} characters`);
    if (!kind.re.test(v)) throw badRequest(r.kind === 'text' || !r.kind ? `${label} has a hidden control character. Retype it` : `${label} can contain ${kind.hint}`);
    const junk = textQualityError(v, label, qualityOf(r));
    if (junk) throw badRequest(junk);
    return v;
};

/** A rejection reason the applicant will read: at least 5 characters of real words. */
const rejectionReason = (value, who) => {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (raw.length < 5) throw badRequest(`Give a reason for rejecting: ${who} sees it`);
    return text(raw, 'Reason', 'reason', { required: true });
};

/** Whole number in [min, max]. Accepts numbers or digit-only strings; rejects 1e5, 2.5, "12abc". */
const int = (value, label, { min, max, required = false } = {}) => {
    if (value === undefined || value === null || value === '') {
        if (required) throw badRequest(`${label} is required`);
        return undefined;
    }
    const s = String(value).trim();
    if (!/^-?\d+$/.test(s)) throw badRequest(`${label} must be a whole number`);
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw badRequest(`${label} must be between ${min.toLocaleString('en-IN')} and ${max.toLocaleString('en-IN')}`);
    return n;
};

/** Indian PIN code: 6 digits, not starting with 0. */
const pincode = (value, { required = false } = {}) => {
    const v = String(value ?? '').trim();
    if (!v) {
        if (required) throw badRequest('PIN code is required');
        return undefined;
    }
    if (!/^[1-9]\d{5}$/.test(v)) throw badRequest('PIN code must be 6 digits and cannot start with 0');
    return v;
};

/** Mobile number with country code. Returns { countryCode, phone } or undefined when optional and empty. */
const mobile = (countryCode, value, label, { required = false } = {}) => {
    const n = digits(value);
    if (!n) {
        if (required) throw badRequest(`${label} is required`);
        return undefined;
    }
    if (/[^\d\s()+-]/.test(String(value))) throw badRequest(`${label} can contain digits only`);
    const cc = digits(countryCode) || DEFAULT_CC;
    const err = phoneError(cc, n);
    if (err) throw badRequest(`${label}: ${err.replace(/^Mobile number /, '').replace(/^is /, '')}`);
    return { countryCode: cc, phone: n };
};

/** True for text that is clearly not a real name (WWWW, qwerty, xkcdfg, lalala); same rules as every name field. */
const looksLikeGibberish = (value) => Boolean(textQualityError(String(value ?? '').trim(), 'Name', 'name'));

/** A person's full name: letters only (any script), 2-80 characters, not gibberish. */
const personName = (value, label) => {
    const v = text(value, label, 'personName', { required: true });
    if (looksLikeGibberish(v)) throw badRequest(`${label} does not look like a real name`);
    return v;
};

module.exports = { KINDS, LIMITS, text, rejectionReason, textQualityError, int, pincode, mobile, looksLikeGibberish, personName };
