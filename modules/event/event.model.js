const mongoose = require('mongoose');
const { ALL_EVENT_CATEGORIES } = require('../../utils/eventCategories');

/**
 * One collection for the three event families shown in the app:
 *   YATRA     - mega pilgrimage hubs (Kumbh Mela, Pandharpur Wari) with services underneath
 *   PUBLIC    - paid public events (tickets bought at checkout) with an entry pass
 *   CORPORATE - invitation-only events unlocked with an access code
 */
const sessionSchema = new mongoose.Schema(
    {
        code: { type: String, required: true },
        title: { type: String, required: true },
        kind: { type: String, enum: ['SESSION', 'MEAL'], default: 'SESSION' },
        time: String,
    },
    { _id: false }
);

const eventSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true },
        slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
        kind: { type: String, enum: ['YATRA', 'PUBLIC', 'CORPORATE'], required: true },
        tagline: { type: String, maxlength: 120 },
        description: { type: String, maxlength: [500, 'Description can be at most 500 characters'] },
        city: { type: String, required: true, maxlength: 60 },
        state: { type: String, maxlength: 60 },
        venue: { type: String, maxlength: 120 },
        startDate: { type: Date, required: true },
        endDate: { type: Date, required: true },

        // YATRA
        isFlagship: Boolean, // only stored on the flagship yatra
        expectedFootfall: Number,
        keyDates: { type: [{ _id: false, label: String, date: Date }], default: undefined },
        sectors: { type: [String], default: undefined },
        tips: { type: [{ type: String, maxlength: 200 }], default: undefined }, // practical advice shown on the yatra page
        dailyCostEstimate: { type: Number, min: 0, max: 100000 }, // rupees a pilgrim should plan per day (stay, food, travel); shown as a hint

        // PUBLIC: paid events (headcount is updated atomically when tickets are issued)
        category: { type: String, enum: ALL_EVENT_CATEGORIES },
        address: { type: String, maxlength: 200 }, // street / landmark, typed or from Google Maps
        pincode: { type: String, match: [/^\d{6}$/, 'Pincode must be 6 digits'] },
        location: { _id: false, lat: { type: Number, min: -90, max: 90 }, lng: { type: Number, min: -180, max: 180 } },
        ticketPrice: { type: Number, min: 0 }, // rupees per person
        // Optional: tickets go on sale at this time; before it, only pre-booking (25% now) is open (prebook.service.js)
        bookingOpensAt: { type: Date },
        minAge: { type: Number, min: 0, max: 100 },
        hostName: { type: String, maxlength: 80 },
        contactCountryCode: { type: String, match: [/^\d{1,4}$/, 'Country code must be digits'] },
        contactPhone: { type: String, match: [/^\d{6,15}$/, 'Contact number must be digits only'] },
        capacity: { type: Number, min: 0 },
        attendeesCount: { type: Number, min: 0 }, // set to 0 only for PUBLIC / CORPORATE events

        // CORPORATE
        companyName: { type: String, maxlength: 120 },
        accessCode: { type: String, select: false },
        sessions: { type: [sessionSchema], default: undefined },
        // Only these people can claim a badge (matched on their account's mobile number or email)
        invitees: {
            type: [{ _id: false, countryCode: String, phone: String, email: { type: String, lowercase: true }, addedAt: Date }],
            default: undefined,
            select: false,
        },

        organizerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        // Events run by a verified organisation (an approved host) carry its name and a badge
        organiserName: { type: String, maxlength: 120 },
        organiserVerified: { type: Boolean },
        status: { type: String, enum: ['ACTIVE', 'ARCHIVED'], default: 'ACTIVE' },
    },
    { timestamps: true }
);

eventSchema.index({ kind: 1, startDate: 1 });

eventSchema.index({ organizerId: 1 }); // host dashboards and corporate scan desks look events up by organiser
module.exports = mongoose.model('Event', eventSchema);
