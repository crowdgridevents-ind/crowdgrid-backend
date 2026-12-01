/**
 * A full year of public events (January to December 2027) and the capacity rule for public events.
 *
 * Used two ways:
 *   - scripts/seed.js adds them to a fresh demo database;
 *   - scripts/seed-year.js adds them to an existing database WITHOUT wiping anything
 *     (`npm run seed:year`): events already there (same slug) are left alone, so it is safe to re-run.
 *
 * Events are spaced about two weeks apart, so at almost any time of year at least one paid event
 * sits in the 60-to-45-day pre-booking window (prebook.service.js).
 *
 * Capacity rule: concerts (category MUSIC) seat 600 to 700; every other public event 60 to 70.
 */
const { istDateTime } = require('../utils/time');

/** Concerts are big; everything else is kept small. The number is fixed per event (from its slug). */
const capacityFor = (category, slug) => {
    let h = 0;
    for (const ch of String(slug)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return category === 'MUSIC' ? 600 + (h % 11) * 10 : 60 + (h % 11);
};

const PLACES = {
    nashikRamkund: { city: 'Nashik', state: 'Maharashtra', venue: 'Ramkund Ghat, Gate 1', address: 'Ramkund, Panchavati, Nashik', pincode: '422003', location: { lat: 20.0059, lng: 73.7897 } },
    nashikKalidas: { city: 'Nashik', state: 'Maharashtra', venue: 'Mahakavi Kalidas Kala Mandir', address: 'Shalimar, Nashik', pincode: '422001', location: { lat: 19.9989, lng: 73.7883 } },
    nashikGolf: { city: 'Nashik', state: 'Maharashtra', venue: 'Golf Club Ground', address: 'Old Agra Road, Nashik', pincode: '422002', location: { lat: 20.0016, lng: 73.7718 } },
    trimbak: { city: 'Trimbakeshwar', state: 'Maharashtra', venue: 'Trimbakeshwar Temple, east gate', address: 'Trimbak, Nashik district', pincode: '422212', location: { lat: 19.9324, lng: 73.5308 } },
    puneShaniwar: { city: 'Pune', state: 'Maharashtra', venue: 'Shaniwar Wada Lawns', address: 'Shaniwar Peth, Pune', pincode: '411030', location: { lat: 18.5195, lng: 73.8553 } },
    puneBalgandharva: { city: 'Pune', state: 'Maharashtra', venue: 'Balgandharva Rangmandir', address: 'Jangli Maharaj Road, Shivajinagar, Pune', pincode: '411004', location: { lat: 18.5236, lng: 73.8478 } },
    puneCollege: { city: 'Pune', state: 'Maharashtra', venue: 'College of Agriculture Ground', address: 'Shivajinagar, Pune', pincode: '411005', location: { lat: 18.53, lng: 73.847 } },
    puneHall: { city: 'Pune', state: 'Maharashtra', venue: 'Sinhgad Road Community Hall', address: 'Vadgaon Budruk, Pune', pincode: '411041', location: { lat: 18.468, lng: 73.821 } },
    mumbaiShivaji: { city: 'Mumbai', state: 'Maharashtra', venue: 'Shivaji Park', address: 'Dadar West, Mumbai', pincode: '400028', location: { lat: 19.027, lng: 72.838 } },
    mumbaiDome: { city: 'Mumbai', state: 'Maharashtra', venue: 'NSCI Dome', address: 'Worli, Mumbai', pincode: '400018', location: { lat: 19.011, lng: 72.818 } },
    mumbaiKalaGhoda: { city: 'Mumbai', state: 'Maharashtra', venue: 'Jehangir Art Gallery', address: 'Kala Ghoda, Fort, Mumbai', pincode: '400001', location: { lat: 18.9272, lng: 72.8317 } },
    mumbaiDadar: { city: 'Mumbai', state: 'Maharashtra', venue: 'Dadar Station West exit', address: 'Ranade Road, Dadar West, Mumbai', pincode: '400028', location: { lat: 19.019, lng: 72.843 } },
    pandharpur: { city: 'Pandharpur', state: 'Maharashtra', venue: 'Chandrabhaga Ghat viewing stand', address: 'Mahadwar Ghat, Pandharpur', pincode: '413304', location: { lat: 17.678, lng: 75.331 } },
    puri: { city: 'Puri', state: 'Odisha', venue: 'Jagannath Temple, Singhadwara', address: 'Grand Road, Puri', pincode: '752001', location: { lat: 19.8048, lng: 85.8179 } },
    nagpurFutala: { city: 'Nagpur', state: 'Maharashtra', venue: 'Futala Lake promenade', address: 'Futala, Nagpur', pincode: '440010', location: { lat: 21.15, lng: 79.04 } },
    nagpurHall: { city: 'Nagpur', state: 'Maharashtra', venue: 'Raman Science Centre', address: 'Mohan Nagar, Nagpur', pincode: '440001', location: { lat: 21.156, lng: 79.079 } },
    sambhajinagar: { city: 'Chhatrapati Sambhajinagar', state: 'Maharashtra', venue: 'Bibi Ka Maqbara main gate', address: 'Begumpura, Chhatrapati Sambhajinagar', pincode: '431004', location: { lat: 19.901, lng: 75.32 } },
    kolhapurRankala: { city: 'Kolhapur', state: 'Maharashtra', venue: 'Rankala Lake, Chowpatty side', address: 'Rankala, Kolhapur', pincode: '416012', location: { lat: 16.693, lng: 74.214 } },
    kolhapurMahadwar: { city: 'Kolhapur', state: 'Maharashtra', venue: 'Mahadwar Road', address: 'Near Mahalaxmi Temple, Kolhapur', pincode: '416012', location: { lat: 16.7, lng: 74.224 } },
};

// [date, start, end, category, slug, title, price, place, description]
const ROWS = [
    ['2027-01-09', '06:30', '09:00', 'SPORTS', 'godavari-winter-5k', 'Godavari Winter 5K Run', 299, 'nashikGolf',
        'A relaxed five kilometre winter run along the Godavari for all levels. Timing chips, water stations every kilometre, a finisher medal and hot poha at the end. Walkers are welcome too.'],
    ['2027-01-17', '18:30', '22:00', 'MUSIC', 'pune-winter-classical-concert', 'Pune Winter Classical Concert', 999, 'puneCollege',
        'An open-air evening of Hindustani classical music under the winter sky, with vocal and sitar recitals by senior artists. Seating is on mats and chairs; shawls are a good idea after eight.'],
    ['2027-01-24', '11:00', '14:00', 'FOOD', 'kolhapuri-misal-trail', 'Kolhapuri Misal and Tambda Rassa Trail', 449, 'kolhapurMahadwar',
        'A guided tasting walk through four famous Kolhapur kitchens: fiery misal, tambda and pandhra rassa, and a sweet finish of kulfi. Spice levels can be adjusted. Comfortable shoes recommended.'],
    ['2027-01-30', '07:00', '09:30', 'HERITAGE_WALK', 'bibi-ka-maqbara-sunrise-walk', 'Bibi Ka Maqbara Sunrise Walk', 249, 'sambhajinagar',
        'Watch the first light on the marble of the Deccan Taj with a historian, then walk the gardens and the old Panchakki water mill nearby. Entry tickets to the monument and tea are included.'],
    ['2027-02-07', '10:30', '15:30', 'WORKSHOP', 'paithani-weaving-basics', 'Paithani Weaving Basics', 799, 'nashikKalidas',
        'Learn the story of the Paithani sari and try the basic tapestry weave on a small hand loom, guided by weavers from Yeola. All materials provided; take home your own small woven bookmark.'],
    ['2027-02-13', '19:30', '21:30', 'COMEDY_THEATRE', 'pune-comedy-night-feb', 'Marathi and Hindi Comedy Night', 349, 'puneBalgandharva',
        'Five stand-up comics, two languages and one very honest look at Pune traffic, in-laws and the price of vada pav. Some jokes are for grown-ups, so this show is for audiences aged sixteen and up.'],
    ['2027-02-26', '10:00', '17:00', 'TECH', 'smart-cities-crowd-safety-talks', 'Smart Cities and Crowd Safety Talks', 199, 'puneHall',
        'Talks and demos on how cities plan for large gatherings: crowd sensors, route planning, emergency response and open data. Lunch and tea included. Students get a certificate of attendance.'],
    ['2027-03-06', '20:00', '23:59', 'SPIRITUAL', 'mahashivratri-trimbakeshwar-night', 'Mahashivratri Night at Trimbakeshwar', 151, 'trimbak',
        'Reserved seating for the Mahashivratri night aarti and bhajans at Trimbakeshwar, with a separate entry lane, drinking water and prasad. Arrive one hour early; footwear stands are at the east gate.'],
    ['2027-03-21', '10:00', '14:00', 'FESTIVAL', 'holi-colours-shivaji-park', 'Holi Colours at Shivaji Park', 299, 'mumbaiShivaji',
        'A safe and dry Holi with natural gulal, a dhol troupe, thandai and snacks. Colours are herbal and skin friendly. Wear old clothes, bring sunglasses, and leave phones in the free locker area.'],
    ['2027-04-03', '09:30', '13:30', 'KIDS', 'junior-science-camp-nagpur', 'Junior Science Camp', 249, 'nagpurHall',
        'Hands-on experiments for children aged seven to twelve: rockets, slime, simple circuits and a planetarium show. Parents can stay or drop off. Snacks included; every child takes home a kit.'],
    ['2027-04-10', '19:00', '22:30', 'MUSIC', 'sur-jyotsna-film-songs-concert', 'Sur Jyotsna: Marathi Film Songs Concert', 1199, 'mumbaiDome',
        'A live orchestra and six singers perform seventy years of favourite Marathi film songs, from black and white classics to recent hits. Sing-along encouraged. Seating is reserved by section.'],
    ['2027-04-24', '07:00', '10:00', 'SEVA', 'futala-tree-plantation', 'Tree Plantation at Futala Lake', 0, 'nagpurFutala',
        'Join neighbours to plant native saplings along the Futala lake promenade and adopt one to water through the summer. Gloves, tools and breakfast provided. Free, but please register so we plan saplings.'],
    ['2027-05-08', '11:00', '19:00', 'EXHIBITION', 'maharashtra-handloom-exhibition', 'Maharashtra Handloom Exhibition', 99, 'mumbaiKalaGhoda',
        'Saris, shawls and fabrics from twenty weaving clusters across Maharashtra, with live looms and talks by the weavers every two hours. Pieces can be bought directly from the makers at fair prices.'],
    ['2027-05-22', '19:30', '22:30', 'OTHER', 'rankala-night-sky-watch', 'Night Sky Watch at Rankala Lake', 199, 'kolhapurRankala',
        'Look at Jupiter, Saturn and the Moon through telescopes with the local astronomy club, and learn to find constellations by eye. Clear skies permitting; if clouded out, the ticket moves to the next date.'],
    ['2027-06-05', '06:00', '12:00', 'SPORTS', 'brahmagiri-monsoon-trek', 'Brahmagiri Monsoon Trek', 499, 'trimbak',
        'A guided first-rain trek up Brahmagiri hill to the source of the Godavari, with trained trek leaders and a first-aid team. Moderate difficulty. Bring a raincoat, grippy shoes and two litres of water.'],
    ['2027-06-19', '14:00', '17:30', 'WORKSHOP', 'pottery-for-beginners-pune', 'Pottery for Beginners', 899, 'puneHall',
        'Spend an afternoon at the potter wheel: centring clay, pulling up a wall and shaping a small bowl. Instructors guide every step. Your piece is fired and ready to collect two weeks later.'],
    ['2027-07-03', '16:30', '19:30', 'FOOD', 'monsoon-vada-pav-chai-trail', 'Monsoon Vada Pav and Chai Trail', 349, 'mumbaiDadar',
        'Walk Dadar in the rain tasting the best vada pav, bhaji, cutting chai and a hot sol kadhi, with stories of the stalls that have fed the city for decades. Umbrellas provided for the group.'],
    ['2027-07-14', '05:00', '09:00', 'SPIRITUAL', 'ashadhi-ekadashi-ghat-seating', 'Ashadhi Ekadashi Ghat Seating', 101, 'pandharpur',
        'Reserved seating at the Chandrabhaga ghat for the Ashadhi Ekadashi morning, as the palkhis arrive and the warkaris bathe. Water, first aid and toilets near the stand. Please arrive before 4:30 am.'],
    ['2027-07-31', '18:00', '21:00', 'COMEDY_THEATRE', 'marathi-natak-evening-nashik', 'Marathi Natak Evening', 299, 'nashikKalidas',
        'A popular Marathi family comedy play performed by a touring Mumbai company, followed by a short chat with the cast. Running time about two and a half hours with one interval. Suitable for all ages.'],
    ['2027-08-14', '19:00', '23:00', 'MUSIC', 'vande-mataram-live-concert', 'Vande Mataram Live: Independence Eve Concert', 799, 'mumbaiShivaji',
        'Patriotic songs old and new, a folk dance troupe and a midnight flag salute on the eve of Independence Day. Families welcome. Gates open at six; food stalls and water points inside the ground.'],
    ['2027-08-28', '16:00', '18:30', 'HERITAGE_WALK', 'puri-old-town-heritage-walk', 'Puri Old Town Heritage Walk', 249, 'puri',
        'Walk the lanes around the Jagannath temple with a local guide: the mathas, the pattachitra painters, the chhappan bhog kitchens and the stories behind the Rath Yatra. Ends with khaja tasting.'],
    ['2027-09-04', '18:00', '22:00', 'FESTIVAL', 'ganeshotsav-pandal-tour-pune', 'Ganeshotsav Pandal Tour', 399, 'puneShaniwar',
        'A guided evening visit to five of the best known Ganesh mandals in old Pune, with priority queue entry at two of them, aarti at Dagdusheth and modak at the end. Expect crowds; wear comfortable shoes.'],
    ['2027-09-18', '10:00', '12:00', 'KIDS', 'kids-storytelling-morning-nashik', 'Kids Storytelling Morning', 149, 'nashikKalidas',
        'Stories from the Panchatantra and Maharashtra folk tales, told with puppets and music for children aged four to nine. Each child makes a small paper puppet to take home. One adult per family.'],
    ['2027-10-02', '07:00', '10:00', 'SEVA', 'gandhi-jayanti-ghat-cleanup', 'Gandhi Jayanti Ghat Clean-up', 0, 'nashikRamkund',
        'Mark Gandhi Jayanti by cleaning the ghats at Ramkund with the municipal team and local schools. Gloves, bags and breakfast provided; waste is sorted and recycled. Free, please register for a kit.'],
    ['2027-10-07', '19:30', '23:30', 'MUSIC', 'navratri-dandiya-live', 'Navratri Dandiya Live with Folk Band', 899, 'mumbaiDome',
        'Play garba and dandiya to a live folk band and singers through the night. Dandiya sticks are provided at the gate; traditional dress is encouraged. Water and snack stalls inside, cloak room near Gate 2.'],
    ['2027-10-23', '11:00', '20:00', 'EXHIBITION', 'diwali-crafts-exhibition-pune', 'Diwali Crafts Exhibition', 49, 'puneShaniwar',
        'Hand-made diyas, lanterns, rangoli colours, toran and gifts from artisans and self-help groups across the state. Live rangoli and lantern-making demonstrations every evening. Entry fee supports the makers.'],
    ['2027-11-06', '10:00', '17:00', 'TECH', 'nagpur-startup-pitch-day', 'Nagpur Startup Pitch Day', 299, 'nagpurHall',
        'Twenty early-stage startups from Vidarbha pitch to investors and mentors, with panels on funding, hiring and building for small towns. Lunch included. Students and founders welcome; networking from four.'],
    ['2027-11-20', '15:00', '18:00', 'OTHER', 'pune-book-swap-afternoon', 'Book Swap and Reading Afternoon', 99, 'puneHall',
        'Bring up to five books you have finished and swap them for ones you have not read, in Marathi, Hindi or English. A short reading by a local author, tea and biscuits. Leftover books go to a school library.'],
    ['2027-12-04', '06:00', '10:00', 'SPORTS', 'kolhapur-cyclothon', 'Kolhapur Cyclothon', 399, 'kolhapurRankala',
        'Choose a 20 or 40 kilometre ride from Rankala lake past the Panchganga ghats and back. Marshals, water and a mechanic on route; helmets are compulsory. Every finisher gets a medal and breakfast.'],
    ['2027-12-18', '19:00', '22:30', 'MUSIC', 'year-end-sufi-concert-pune', 'Year-end Sufi Concert', 1499, 'puneCollege',
        'Close the year with an evening of Sufi qawwali and folk songs by a celebrated ensemble, under the stars. Seating is reserved by section; gates open at six. Warm clothes recommended for the late evening.'],
];

/** The 30 events, ready for Event.create (without organiser fields, which the caller adds). */
const yearEvents = () =>
    ROWS.map(([date, start, end, category, slug, title, ticketPrice, place, description]) => ({
        kind: 'PUBLIC',
        status: 'ACTIVE',
        slug,
        title,
        category,
        description,
        ...PLACES[place],
        startDate: istDateTime(date, start),
        endDate: istDateTime(date, end),
        ticketPrice,
        capacity: capacityFor(category, slug),
        attendeesCount: 0,
    }));

/**
 * Adds the year's events that are not there yet (matched by slug). Existing events are never changed.
 * `organiser` holds the host fields copied onto each new event (organizerId, organiserName, ...).
 */
const addYearEvents = async (Event, organiser) => {
    const existing = new Set((await Event.find({ slug: { $in: ROWS.map((r) => r[4]) } }, 'slug').lean()).map((e) => e.slug));
    const toAdd = yearEvents()
        .filter((e) => !existing.has(e.slug))
        .map((e) => ({ ...e, ...organiser }));
    if (toAdd.length) await Event.insertMany(toAdd);
    return { added: toAdd.length, alreadyThere: existing.size };
};

/**
 * Applies the capacity rule to every public event. Capacity never goes below the people already
 * booked (real tickets), so a busy event keeps its booked number as its capacity.
 * With { fitAttendees: true } (fresh demo data only) the demo headcount is scaled down to fit instead.
 */
const normaliseCapacities = async (Event, { fitAttendees = false } = {}) => {
    const events = await Event.find({ kind: 'PUBLIC' }, 'slug title category capacity attendeesCount').lean();
    const changed = [];
    const keptForBookings = [];
    for (const e of events) {
        const target = capacityFor(e.category, e.slug);
        const booked = e.attendeesCount || 0;
        const set = {};
        if (booked > target && fitAttendees) set.attendeesCount = Math.round(target * 0.6);
        const capacity = fitAttendees ? target : Math.max(target, booked);
        if (capacity !== e.capacity) set.capacity = capacity;
        if (!Object.keys(set).length) continue;
        await Event.updateOne({ _id: e._id }, { $set: set });
        changed.push(`${e.title}: ${e.capacity} -> ${capacity}`);
        if (capacity > target) keptForBookings.push(`${e.title} (${booked} already booked)`);
    }
    return { changed, keptForBookings };
};

const HOST_FIELDS = 'organizerId organiserName organiserVerified hostName contactCountryCode contactPhone';

/** The new events are listed under the same host as the existing demo public events. */
const findOrganiser = async (Event) => {
    const sample =
        (await Event.findOne({ kind: 'PUBLIC', organiserVerified: true }, HOST_FIELDS).sort({ createdAt: 1 }).lean()) ||
        (await Event.findOne({ kind: 'PUBLIC' }, HOST_FIELDS).sort({ createdAt: 1 }).lean());
    if (sample?.organizerId) {
        const { _id, ...fields } = sample;
        return fields;
    }
    const User = require('../modules/auth/user.model');
    const admin = await User.findOne({ role: 'SUPER_ADMIN' }, '_id name').lean();
    if (!admin) return null;
    return { organizerId: admin._id, hostName: admin.name };
};

/**
 * The public events of the original demo seed. On the live site they are replaced by the 2027
 * calendar: archived (hidden from listings, bookings and passes kept), never deleted.
 */
const OLD_SEED_SLUGS = [
    'ramkund-maha-aarti', 'godavari-deepotsav-seating', 'panchavati-heritage-walk', 'bhajan-sandhya-kalidas',
    'godavari-riverside-10k', 'shaniwar-wada-sunday-yoga', 'nashik-grape-misal-walk', 'dadar-farmers-handloom-market',
    'pune-crowd-tech-meetup', 'marathi-standup-night', 'sangeet-natak-katyar', 'kumbh-through-the-ages-photos',
    'warli-painting-workshop', 'mumbai-rangoli-diya-festival', 'pune-science-fun-day-kids', 'ghat-cleanup-drive',
    'wakhari-ringan-seating', 'chandrabhaga-kirtan-sandhya', 'bada-danda-viewing-gallery', 'suna-besha-darshan-walk',
    'lokgeet-sandhya-godavari', 'lecture-history-simhastha',
];
// Only copies made before the switch to the 2027 calendar; a database seeded later keeps its demo events
const RETIRE_BEFORE = new Date('2026-12-01T08:00:00Z');

/** One-time: hides the old demo public events and fixes the Ashadhi Ekadashi date (14 July 2027). */
const retireOldSeedEvents = async (Event) => {
    const archived = await Event.updateMany(
        { kind: 'PUBLIC', status: 'ACTIVE', slug: { $in: OLD_SEED_SLUGS }, createdAt: { $lt: RETIRE_BEFORE } },
        { $set: { status: 'ARCHIVED' } }
    );
    await Event.updateOne(
        { slug: 'ashadhi-ekadashi-ghat-seating', startDate: istDateTime('2027-07-17', '05:00') },
        { $set: { startDate: istDateTime('2027-07-14', '05:00'), endDate: istDateTime('2027-07-14', '09:00') } }
    );
    return archived.modifiedCount || 0;
};

/**
 * Run by server.js on start-up: adds any of the 2027 events that are missing. Only when it actually
 * added something does it apply the capacity rule, so after the first start nothing is touched
 * again (a host's later capacity changes are kept). Never deletes anything.
 */
const ensureYearEvents = async (Event) => {
    const retired = await retireOldSeedEvents(Event);
    if (retired) console.log(`[events] archived ${retired} old demo public events (replaced by the 2027 calendar)`);
    const missing = ROWS.length - (await Event.countDocuments({ slug: { $in: ROWS.map((r) => r[4]) } }));
    if (missing <= 0) return null;
    const organiser = await findOrganiser(Event);
    if (!organiser) return null; // empty database: `npm run seed` builds everything
    const added = await addYearEvents(Event, organiser);
    const caps = await normaliseCapacities(Event);
    return { ...added, capacitiesChanged: caps.changed.length };
};

module.exports = { ROWS, yearEvents, addYearEvents, normaliseCapacities, capacityFor, findOrganiser, ensureYearEvents, retireOldSeedEvents, OLD_SEED_SLUGS };
