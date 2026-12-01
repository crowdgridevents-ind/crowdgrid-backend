const mongoose = require('mongoose');
const LostFoundReport = require('./lostfound.model');
const { Photo, sniffImage } = require('./photo.model');
const { hasPermission, STAFF } = require('../../config/roles');
const audit = require('../audit/audit.service');
const { badRequest, forbidden, notFound } = require('../../utils/httpError');
const v = require('../../utils/validate');

const FIELDS = ['eventId', 'personName', 'age', 'gender', 'description', 'clothes', 'lastSeenAt', 'currentlyAt'];

/** `photo` = { buffer } from the upload, saved only after every field has passed its checks. */
const create = async (user, body = {}, photo = null) => {
    const kind = String(body.kind || '').toUpperCase();
    if (!['MISSING', 'FOUND'].includes(kind)) throw badRequest('kind must be MISSING or FOUND');
    const perm = kind === 'MISSING' ? 'report:missing:create' : 'report:found:create';
    if (!hasPermission(user.role, perm)) {
        throw forbidden(kind === 'FOUND' ? 'Only police, officials and volunteers post found persons' : 'Your role cannot file missing reports');
    }
    const data = Object.fromEntries(FIELDS.filter((k) => body[k] !== undefined && body[k] !== '').map((k) => [k, body[k]]));
    if (data.eventId && !mongoose.isValidObjectId(data.eventId)) delete data.eventId;
    // Same rules as the report form in the browser
    data.personName = v.text(data.personName, "Person's name", 'personName', { required: kind === 'MISSING' });
    data.age = v.int(data.age, 'Approx. age', { min: 0, max: 120 });
    // Pilgrims choose Male / Female; staff posting a found person may leave it unknown
    if (data.gender !== undefined) {
        data.gender = String(data.gender).toUpperCase();
        const allowed = kind === 'MISSING' ? ['MALE', 'FEMALE'] : ['MALE', 'FEMALE', 'UNKNOWN'];
        if (!allowed.includes(data.gender)) throw badRequest('Gender must be male or female');
    } else if (kind === 'MISSING') {
        throw badRequest('Choose the gender of the missing person');
    }
    data.description = v.text(data.description, 'Description', 'longText');
    data.clothes = v.text(data.clothes, 'Clothes', 'shortText');
    data.lastSeenAt = v.text(data.lastSeenAt, 'Last seen at', 'venue', { required: kind === 'MISSING' });
    data.currentlyAt = v.text(data.currentlyAt, 'Currently at', 'venue');
    const contact = v.mobile(body.contactCountryCode, body.contactPhone, 'Contact number');
    data.contactCountryCode = contact ? contact.countryCode : user.countryCode || '91';
    data.contactPhone = contact ? contact.phone : user.phone;
    const personPhone = v.mobile(body.personCountryCode, body.personPhone, "Missing person's mobile");
    if (personPhone) {
        data.personCountryCode = personPhone.countryCode;
        data.personPhone = personPhone.phone;
    }
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];

    // Photo last: a rejected report never leaves an orphan image behind
    let saved = null;
    if (photo) {
        const contentType = sniffImage(photo.buffer);
        if (!contentType) throw badRequest('The photo must be a JPEG, PNG or WEBP image');
        saved = await Photo.create({ data: photo.buffer, contentType, size: photo.buffer.length, uploadedBy: user._id });
    }
    try {
        const report = await LostFoundReport.create({ ...data, kind, photoUrl: saved ? `/api/lost-found/photos/${saved._id}` : undefined, reportedBy: user._id });
        if (saved) await Photo.updateOne({ _id: saved._id }, { $set: { reportId: report._id } });
        return report.toObject();
    } catch (err) {
        if (saved) await Photo.deleteOne({ _id: saved._id });
        throw err;
    }
};

/** Public bulletin. Contact numbers are only shown to staff and to the reporter. */
const list = async (viewer, { kind, status = 'OPEN', eventId, q } = {}) => {
    const filter = {};
    if (kind) filter.kind = String(kind).toUpperCase();
    if (status && status !== 'ALL') filter.status = String(status);
    // Reports filed before the yatra page finished loading have no event: keep them in every list
    if (eventId && mongoose.isValidObjectId(eventId)) filter.$and = [{ $or: [{ eventId }, { eventId: { $exists: false } }, { eventId: null }] }];
    if (q) {
        const rx = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 50), 'i');
        filter.$or = [{ personName: rx }, { description: rx }, { clothes: rx }, { lastSeenAt: rx }, { currentlyAt: rx }];
    }
    const reports = await LostFoundReport.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    const isStaff = viewer && STAFF.includes(viewer.role);
    return reports.map((r) => {
        const own = viewer && String(r.reportedBy) === String(viewer._id);
        if (isStaff || own) return r;
        const { contactPhone, personPhone, ...rest } = r;
        return rest;
    });
};

const markReunited = async (id, actor) => {
    const report = await LostFoundReport.findByIdAndUpdate(id, { $set: { status: 'REUNITED' } }, { returnDocument: 'after' }).lean();
    if (!report) throw notFound('Report not found');
    audit.record({ actor, action: 'PERSON_REUNITED', targetType: 'LostFoundReport', targetId: report._id, summary: `${actor?.name || 'Staff'} marked ${report.personName || 'a person'} as reunited` });
    return report;
};

module.exports = { create, list, markReunited };
