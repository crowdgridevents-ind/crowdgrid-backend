const express = require('express');
const analytics = require('./analytics.service');
const { requireAuth, requirePermission } = require('../../middleware/auth');

const router = express.Router();
const q = (req) => ({ eventId: req.query.eventId && String(req.query.eventId), days: req.query.days && String(req.query.days), report: req.query.report && String(req.query.report), providerId: req.query.providerId && String(req.query.providerId) });

// The overview reads every pass of the period, so it is heavy on a 512 MB server.
// Keep each result for 60 s and let concurrent requests share one computation.
const OVERVIEW_TTL_MS = 60 * 1000;
const overviewCache = new Map(); // `${eventId}|${days}` -> { at, value?, pending? }
const cachedOverview = (query) => {
    const key = `${query.eventId || ''}|${query.days || ''}`;
    const hit = overviewCache.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && Date.now() - hit.at < OVERVIEW_TTL_MS) return Promise.resolve(hit.value);
    if (overviewCache.size >= 20) overviewCache.clear(); // bounded: a handful of events x 3 day options
    const pending = analytics.overview(query).then(
        (value) => { overviewCache.set(key, { at: Date.now(), value }); return value; },
        (err) => { overviewCache.delete(key); throw err; }
    );
    overviewCache.set(key, { at: 0, pending });
    return pending;
};

// District control room: bookings, meals, occupancy, revenue, SOS response, busiest scan hours
router.get('/overview', requireAuth, requirePermission('analytics:view'), async (req, res) => {
    res.json(await cachedOverview(q(req)));
});

// Download a report as CSV (opens in Excel / Google Sheets)
router.get('/export', requireAuth, requirePermission('analytics:view'), async (req, res) => {
    const { filename, body } = await analytics.exportCsv(q(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(`﻿${body}`); // BOM so Excel reads ₹ and Indian names correctly
});

// NGO portal: the organisation's own camps and kitchens
router.get('/ngo', requireAuth, requirePermission('analytics:ngo'), async (req, res) => {
    res.json(await analytics.ngoOverview(req.user, q(req)));
});

module.exports = router;
