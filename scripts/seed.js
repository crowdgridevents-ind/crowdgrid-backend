/**
 * Seeds realistic demo data for CrowdGrid.
 *   npm run seed
 *
 * WARNING: deletes every CrowdGrid collection in the database in MONGO_URI first.
 *
 * Flagship: Simhastha Kumbh Mela at Nashik-Trimbakeshwar (Dhwajarohan 31 Oct 2026,
 * concludes 24 Jul 2028; Amrut Snan 2 Aug, 31 Aug, 11/12 Sep 2027).
 * Services (camps, kitchens, shuttles) are seeded as already operating from today
 * so every flow can be demonstrated live.
 */
require('dotenv').config();
require('../utils/dns'); // optional DNS_SERVERS override for Atlas
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const User = require('../modules/auth/user.model');
const Event = require('../modules/event/event.model');
const Provider = require('../modules/provider/provider.model');
const { Lodging, LodgingBooking } = require('../modules/lodging/lodging.model');
const { BedAssignment } = require('../modules/lodging/beds');
const { LodgingNight } = require('../modules/lodging/nights');
const { FoodCenter, FoodSlot, MEALS } = require('../modules/food/food.model');
const { Pass } = require('../modules/pass/pass.model');
const TransitRoute = require('../modules/transit/transit.model');
const { LaneStatus } = require('../modules/route/lane.model');
const { SEED_STATUS } = require('../modules/route/network.nashik');
const { VolunteerApplication } = require('../modules/volunteer/volunteer.model');
const { HostApplication } = require('../modules/host/host.model');
const { KitchenApplication, ServiceRequest } = require('../modules/kitchen/kitchen.model');
const { Programme } = require('../modules/programme/programme.model');
const SosIncident = require('../modules/sos/sos.model');
const LostFoundReport = require('../modules/lostfound/lostfound.model');
const { Photo: LostFoundPhoto } = require('../modules/lostfound/photo.model');
const AuditLog = require('../modules/audit/audit.model');
const Order = require('../modules/order/order.model');
const passToken = require('../utils/passToken');
const { buildHistory, insertHistory } = require('./demo-history');
const { istDate, istDateTime, addDays } = require('../utils/time');
const { addYearEvents, normaliseCapacities } = require('./year-events');

// Demo password comes from .env so it never sits in the public repo.
const PASSWORD = process.env.SEED_PASSWORD;
const today = istDate();
// Corporate summit access code: from .env, or a fresh random one each seed
const CORPORATE_CODE = process.env.SEED_ACCESS_CODE || String(require('crypto').randomInt(100000, 1000000));

const SECTORS = {
    RAMKUND: 'Sector 1 - Ramkund Ghat',
    TAPOVAN: 'Sector 2 - Tapovan Sadhugram',
    PANCHAVATI: 'Sector 3 - Panchavati',
    TRIMBAK: 'Sector 4 - Trimbakeshwar',
    NASHIK_ROAD: 'Sector 5 - Nashik Road',
};

async function main() {
    // `npm run seed:test` fills the test database (TEST_MONGO_URI) instead of the shared one
    const uri = process.argv.includes('--test') ? require('./test-db').testDbUri() : process.env.MONGO_URI;
    if (!uri) throw new Error('MONGO_URI missing in .env');
    if (!PASSWORD || PASSWORD.length < 8) throw new Error('Set SEED_PASSWORD in .env (8+ characters, a letter and a number): the password for every demo account');
    if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production database');
    await require('../utils/dns').connectMongo(mongoose, uri);
    console.log('Connected. Clearing CrowdGrid collections...');

    const models = [User, Event, Provider, Lodging, LodgingBooking, BedAssignment, LodgingNight, FoodCenter, FoodSlot, Pass, TransitRoute, VolunteerApplication, SosIncident, LostFoundReport, LostFoundPhoto, AuditLog, Order, LaneStatus, TransitRoute.TransitDay, HostApplication, KitchenApplication, ServiceRequest, Programme];
    for (const m of models) {
        await m.deleteMany({});
        await m.syncIndexes();
    }
    // Old v1 collection no longer used
    await mongoose.connection.db.dropCollection('corporates').catch(() => {});

    // ---------- Users (one per role) ----------
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const mk = (name, phone, role, extra = {}) => ({ name, phone, role, passwordHash, ...extra });
    const [superAdmin, authority, ngoAdmin, corporateAdmin, volunteer, pilgrim, pilgrim2, ngoAdmin2, applicant] = await User.insertMany([
        mk('Platform Super Admin', '9000000001', 'SUPER_ADMIN', { email: 'admin@crowdgrid.test' }),
        mk('District Control Room, Nashik', '9000000002', 'AUTHORITY'),
        mk('Sanjay Kulkarni', '9000000003', 'NGO_ADMIN'),
        mk('Priya Menon', '9000000004', 'CORPORATE_ADMIN', { organisationName: 'Sahyadri Infra Pvt Ltd' }),
        mk('Amit Jadhav', '9000000005', 'VOLUNTEER'),
        mk('Ramesh Patil', '9000000006', 'USER'),
        mk('Sunita Deshmukh', '9000000007', 'USER'),
        mk('Meera Iyer', '9000000008', 'NGO_ADMIN'),
        mk('Rahul Pawar', '9000000009', 'USER'),
    ]);

    // ---------- Events ----------
    const simhastha = await Event.create({
        title: 'Simhastha Kumbh Mela 2026–28',
        slug: 'simhastha-kumbh-2027',
        kind: 'YATRA',
        tagline: 'Nashik, Maharashtra',
        description:
            'The Simhastha Kumbh on the banks of the Godavari at Nashik and Trimbakeshwar. Find verified shelter, langar, transport and help in one place.',
        city: 'Nashik',
        state: 'Maharashtra',
        venue: 'Ramkund & Kushavarta Kund',
        startDate: istDateTime('2026-10-31', '06:00'),
        endDate: istDateTime('2028-07-24', '18:00'),
        isFlagship: true,
        expectedFootfall: 50000000,
        keyDates: [
            { label: 'Dhwajarohan (flag hoisting)', date: istDateTime('2026-10-31', '06:00') },
            { label: '1st Amrut Snan', date: istDateTime('2027-08-02', '04:00') },
            { label: '2nd Amrut Snan', date: istDateTime('2027-08-31', '04:00') },
            { label: '3rd Amrut Snan (Nashik)', date: istDateTime('2027-09-11', '04:00') },
        ],
        tips: [
            'Amrut Snan days are the busiest: start before dawn and use the "Walk to ghat" tab for the least crowded lanes.',
            'Akharas bathe first on Amrut Snan days. Pilgrims are let in to the ghats after them.',
            'Keep your QR pass on your phone and a printed copy. One QR works for your stay, meals and bus.',
            'Fix a meeting point with your family. If someone is missing, report it here and go to the nearest help booth.',
        ],
        sectors: Object.values(SECTORS),
        organizerId: authority._id,
    });

    // Secondary yatras: dates are indicative, confirm against the official calendar before presenting
    const wari = await Event.create({
        title: 'Pandharpur Ashadhi Wari 2027',
        slug: 'pandharpur-ashadhi-wari-2027',
        kind: 'YATRA',
        tagline: 'Pandharpur, Maharashtra',
        description:
            'The 700-year-old Wari: lakhs of Warkaris walk about 250 km with the palkhis of Sant Dnyaneshwar (from Alandi) and Sant Tukaram (from Dehu) to Lord Vitthal at Pandharpur for Ashadhi Ekadashi. Book camps along the palkhi route, annadanam and shuttles here.',
        city: 'Pandharpur',
        state: 'Maharashtra',
        venue: 'Vitthal Rukmini Mandir & Chandrabhaga Ghat',
        startDate: istDateTime('2027-06-25', '06:00'),
        endDate: istDateTime('2027-07-18', '20:00'),
        expectedFootfall: 1500000,
        // Ekadashi and Purnima dates from the 2027 panchang; palkhi departure is announced by the sansthans
        keyDates: [
            { label: 'Palkhis leave Dehu and Alandi (expected)', date: istDateTime('2027-06-25', '16:00') },
            { label: 'Palkhis reach Wakhari, near Pandharpur', date: istDateTime('2027-07-13', '12:00') },
            { label: 'Ashadhi Ekadashi: darshan and Chandrabhaga snan', date: istDateTime('2027-07-14', '02:00') },
            { label: 'Gopalkala at Gopalpur (Wari ends)', date: istDateTime('2027-07-18', '10:00') },
        ],
        tips: [
            'Darshan queues on Ekadashi can run 10 to 15 hours. Mukh darshan (face darshan) is much shorter.',
            'It is monsoon: carry a raincoat or plastic sheet, and wear footwear with grip for wet ghats.',
            'Bathe at Chandrabhaga only at marked ghats with lifeguards. The river runs fast after rain.',
            'Walk with your dindi. If you get separated, go to the nearest help booth or press SOS here.',
        ],
        sectors: ['Chandrabhaga Ghat', 'Wakhari Palkhi Tal', 'Temple Precinct'],
        organizerId: authority._id,
    });
    const rath = await Event.create({
        title: 'Jagannath Rath Yatra 2027',
        slug: 'jagannath-rath-yatra-2027',
        kind: 'YATRA',
        tagline: 'Puri, Odisha',
        description:
            'Lord Jagannath, Balabhadra and Devi Subhadra leave the Shree Mandir on three giant chariots, pulled by devotees along Bada Danda to Gundicha Temple, and return nine days later. Book shelter, bhog and shuttles here.',
        city: 'Puri',
        state: 'Odisha',
        venue: 'Shree Jagannath Temple & Bada Danda',
        startDate: istDateTime('2027-06-18', '06:00'),
        endDate: istDateTime('2027-07-16', '20:00'),
        expectedFootfall: 1000000,
        // Snana Purnima and Rath Yatra from the 2027 panchang; Bahuda and Suna Besha follow it
        keyDates: [
            { label: 'Snana Purnima (bathing festival)', date: istDateTime('2027-06-18', '06:00') },
            { label: 'Rath Yatra: chariots pulled to Gundicha', date: istDateTime('2027-07-05', '14:00') },
            { label: 'Bahuda Yatra: return journey', date: istDateTime('2027-07-13', '14:00') },
            { label: 'Suna Besha: deities in gold', date: istDateTime('2027-07-14', '17:00') },
        ],
        tips: [
            'Bada Danda gets very crowded when the chariots move. Stay on the side lanes and follow police barricades.',
            'It is hot and humid: drink water often. Free water and ORS points are marked at each shelter.',
            'Mobile phones and bags are not allowed inside Shree Mandir. Use the shoe and phone counters.',
            'Keep children close and note your meeting point. If someone is missing, report it here right away.',
        ],
        sectors: ['Bada Danda', 'Gundicha Temple', 'Swargadwar'],
        organizerId: authority._id,
    });

    // Public events are paid: tickets are bought at checkout (simulated payment)
    const pub = (o) => ({ kind: 'PUBLIC', city: 'Nashik', state: 'Maharashtra', hostName: authority.name, contactPhone: '9000000002', organizerId: authority._id, attendeesCount: 0, ...o });
    const cleanup = await Event.create(pub({
        title: 'Ramkund Maha Aarti: Riverside Seating',
        slug: 'ramkund-maha-aarti',
        category: 'SPIRITUAL',
        description: 'Reserved riverside seating for the evening Godavari Maha Aarti at Ramkund, with a diya and prasad for every guest. Please arrive thirty minutes early; footwear stands and drinking water are at Gate 2.',
        venue: 'Ramkund Ghat, Gate 2',
        address: 'Ramkund, Panchavati, Nashik',
        pincode: '422003',
        location: { lat: 20.0059, lng: 73.7897 },
        startDate: istDateTime(addDays(today, 3), '18:30'),
        endDate: istDateTime(addDays(today, 3), '20:00'),
        capacity: 60,
        attendeesCount: 12,
        ticketPrice: 199,
    }));
    // 52 days out: inside the 60-to-45-day pre-booking window, so it shows "Pre-book for 25%"
    await Event.create(pub({
        title: 'Godavari Deepotsav: Lamp Festival Seating',
        slug: 'godavari-deepotsav-seating',
        category: 'SPIRITUAL',
        description: 'Reserved riverside seating for the Godavari Deepotsav, when thousands of lamps are floated at Ramkund at dusk. Each seat comes with a clay diya and prasad. Pre-book now with 25%; the rest is due when tickets go on sale.',
        venue: 'Ramkund Ghat, Gate 1',
        address: 'Ramkund, Panchavati, Nashik',
        pincode: '422003',
        location: { lat: 20.0062, lng: 73.7893 },
        startDate: istDateTime(addDays(today, 52), '18:00'),
        endDate: istDateTime(addDays(today, 52), '20:30'),
        capacity: 120,
        ticketPrice: 400,
    }));
    await Event.create(pub({
        title: 'Panchavati Heritage Walk',
        slug: 'panchavati-heritage-walk',
        category: 'HERITAGE_WALK',
        description: 'A guided morning walk through Kalaram Mandir, Sita Gufa and the old ghats of Panchavati with a local historian. Small group of two, about two and a half hours; wear comfortable shoes and carry water.',
        venue: 'Kalaram Mandir main gate',
        address: 'Kalaram Mandir Road, Panchavati, Nashik',
        pincode: '422003',
        location: { lat: 20.0072, lng: 73.7934 },
        startDate: istDateTime(addDays(today, 5), '06:30'),
        endDate: istDateTime(addDays(today, 5), '09:00'),
        capacity: 2,
        attendeesCount: 2,
        ticketPrice: 150,
        minAge: 10,
    }));
    await Event.create(pub({
        title: 'Bhajan Sandhya at Kalidas Kala Mandir',
        slug: 'bhajan-sandhya-kalidas',
        category: 'MUSIC',
        description: 'An evening of Marathi and Hindi bhajans by local mandals ahead of Dhwajarohan, with live harmonium, tabla and mridang. Seated auditorium with numbered seats; doors open thirty minutes before start.',
        venue: 'Mahakavi Kalidas Kala Mandir',
        address: 'Shalimar, Nashik',
        pincode: '422001',
        location: { lat: 19.9993, lng: 73.7838 },
        startDate: istDateTime(addDays(today, 6), '19:00'),
        endDate: istDateTime(addDays(today, 6), '21:30'),
        capacity: 400,
        attendeesCount: 137,
        ticketPrice: 99,
    }));
    // A variety of public events beyond the yatras, so every category has something on (Nashik, Pune, Mumbai)
    const city = (name, st = 'Maharashtra') => (o) => pub({ city: name, state: st, ...o });
    const nashik = city('Nashik');
    const pune = city('Pune');
    const mumbai = city('Mumbai');
    const variety = [
        nashik({
            title: 'Godavari Riverside 10K Run',
            slug: 'godavari-riverside-10k',
            category: 'SPORTS',
            hostName: 'Godavari Runners Club',
            description: 'A timed 10 km run along the Godavari promenade from Gangapur Road to Ramkund, with water every 2 km, a medical team on the route and a finisher medal. Bib collection at the start from 5 am; run starts at 6.',
            venue: 'Gangapur Road Promenade, Start Arch',
            address: 'Gangapur Road, Nashik',
            pincode: '422013',
            location: { lat: 20.0112, lng: 73.7655 },
            startDate: istDateTime(addDays(today, 9), '06:00'),
            endDate: istDateTime(addDays(today, 9), '09:00'),
            capacity: 800,
            attendeesCount: 312,
            ticketPrice: 349,
            minAge: 14,
        }),
        pune({
            title: 'Sunday Yoga at Shaniwar Wada Lawns',
            slug: 'shaniwar-wada-sunday-yoga',
            category: 'SPORTS',
            hostName: 'Peth Yoga Collective',
            description: 'A gentle ninety-minute yoga and pranayama session on the lawns in front of Shaniwar Wada, open to all levels. Bring your own mat and water; a few spare mats are available at the registration desk.',
            venue: 'Shaniwar Wada front lawns',
            address: 'Shaniwar Peth, Pune',
            pincode: '411030',
            location: { lat: 18.5195, lng: 73.8553 },
            startDate: istDateTime(addDays(today, 12), '06:30'),
            endDate: istDateTime(addDays(today, 12), '08:00'),
            capacity: 120,
            attendeesCount: 41,
            ticketPrice: 0,
        }),
        nashik({
            title: 'Nashik Grape and Misal Food Walk',
            slug: 'nashik-grape-misal-walk',
            category: 'FOOD',
            hostName: 'Panchavati Food Trails',
            description: 'A three-hour evening walk through the old city tasting Nashik misal, sabudana vada, chivda and fresh grapes from Niphad, with a guide who tells the story behind every stall. Vegetarian; tastings included.',
            venue: 'Ravivar Karanja Chowk',
            address: 'Ravivar Karanja, Nashik',
            pincode: '422001',
            location: { lat: 20.0021, lng: 73.7889 },
            startDate: istDateTime(addDays(today, 4), '17:00'),
            endDate: istDateTime(addDays(today, 4), '20:00'),
            capacity: 25,
            attendeesCount: 11,
            ticketPrice: 449,
        }),
        mumbai({
            title: 'Dadar Farmers and Handloom Market',
            slug: 'dadar-farmers-handloom-market',
            category: 'FOOD',
            hostName: 'Mumbai Growers Network',
            description: 'A weekend market where farmers from Nashik, Satara and Konkan sell fresh produce, millets and pickles, with handloom stalls from Paithan and Solapur. Free entry; carry a cloth bag, plastic is not allowed.',
            venue: 'Shivaji Park, Gate 5',
            address: 'Shivaji Park, Dadar West, Mumbai',
            pincode: '400028',
            location: { lat: 19.0269, lng: 72.8381 },
            startDate: istDateTime(addDays(today, 11), '08:00'),
            endDate: istDateTime(addDays(today, 11), '14:00'),
            capacity: 2000,
            attendeesCount: 540,
            ticketPrice: 0,
        }),
        pune({
            title: 'Crowds, Code and Safety: Tech Meetup',
            slug: 'pune-crowd-tech-meetup',
            category: 'TECH',
            hostName: 'Pune Civic Tech Circle',
            description: 'Short talks on crowd sensing, route planning and emergency apps for large gatherings, followed by open demos from student teams and a networking hour. Laptops welcome; tea and snacks are served at the break.',
            venue: 'Auditorium 2, Innovation Centre',
            address: 'Senapati Bapat Road, Pune',
            pincode: '411016',
            location: { lat: 18.5308, lng: 73.8297 },
            startDate: istDateTime(addDays(today, 8), '17:30'),
            endDate: istDateTime(addDays(today, 8), '20:30'),
            capacity: 180,
            attendeesCount: 96,
            ticketPrice: 0,
            minAge: 16,
        }),
        mumbai({
            title: 'Marathi Stand-up Night',
            slug: 'marathi-standup-night',
            category: 'COMEDY_THEATRE',
            hostName: 'Hasya Katta Productions',
            description: 'Five young comics perform clean stand-up in Marathi and Hindi about trains, joint families and festival crowds, followed by an open-mic slot for first-timers. Seats are numbered; doors open at 7 pm.',
            venue: 'Studio Theatre, Prabhadevi',
            address: 'Prabhadevi, Mumbai',
            pincode: '400025',
            location: { lat: 19.0166, lng: 72.8302 },
            startDate: istDateTime(addDays(today, 10), '19:30'),
            endDate: istDateTime(addDays(today, 10), '21:30'),
            capacity: 150,
            attendeesCount: 88,
            ticketPrice: 299,
            minAge: 16,
        }),
        pune({
            title: 'Sangeet Natak: Katyar Kaljat Ghusli',
            slug: 'sangeet-natak-katyar',
            category: 'COMEDY_THEATRE',
            hostName: 'Pune Natya Mandal',
            description: 'A revival staging of the classic Marathi musical play about two rival singing gharanas, with live classical music on stage. About three hours with one interval; please be seated before the third bell rings.',
            venue: 'Bal Gandharva Rang Mandir',
            address: 'Jangali Maharaj Road, Shivajinagar, Pune',
            pincode: '411004',
            location: { lat: 18.5223, lng: 73.8479 },
            startDate: istDateTime(addDays(today, 15), '18:00'),
            endDate: istDateTime(addDays(today, 15), '21:00'),
            capacity: 600,
            attendeesCount: 233,
            ticketPrice: 250,
        }),
        nashik({
            title: 'Kumbh Through the Ages: Photo Exhibition',
            slug: 'kumbh-through-the-ages-photos',
            category: 'EXHIBITION',
            hostName: 'Nashik Photographic Society',
            description: 'Over one hundred photographs of the Nashik and Trimbakeshwar Kumbh from 1956 to 2015: processions, akhadas, ghats and the people who made them. Captions in Marathi, Hindi and English. Free entry.',
            venue: 'Kusumagraj Smarak Gallery',
            address: 'Gangapur Road, Nashik',
            pincode: '422013',
            location: { lat: 20.0081, lng: 73.7718 },
            startDate: istDateTime(addDays(today, 2), '10:00'),
            endDate: istDateTime(addDays(today, 2), '19:00'),
            capacity: 1000,
            attendeesCount: 120,
            ticketPrice: 0,
        }),
        nashik({
            title: 'Warli Painting Workshop for Beginners',
            slug: 'warli-painting-workshop',
            category: 'WORKSHOP',
            hostName: 'Sahyadri Folk Art Studio',
            description: 'Learn the basic shapes of Warli art and paint your own village scene in white on an earth-red board with an artist from Dahanu. All materials included; you take your painting home at the end.',
            venue: 'Studio 3, Kalagram',
            address: 'Govind Nagar, Nashik',
            pincode: '422009',
            location: { lat: 19.9925, lng: 73.7631 },
            startDate: istDateTime(addDays(today, 7), '11:00'),
            endDate: istDateTime(addDays(today, 7), '14:00'),
            capacity: 30,
            attendeesCount: 17,
            ticketPrice: 600,
            minAge: 8,
        }),
        mumbai({
            title: 'Mumbai Rangoli and Diya Festival',
            slug: 'mumbai-rangoli-diya-festival',
            category: 'FESTIVAL',
            hostName: 'Girgaon Utsav Samiti',
            description: 'A street festival where the lanes of Girgaon are covered in rangoli and lit with thousands of diyas, with lezim troupes, folk music and food stalls. Free to walk in; the rangoli contest closes at 8 pm.',
            venue: 'Khotachiwadi lanes',
            address: 'Girgaon, Mumbai',
            pincode: '400004',
            location: { lat: 18.9555, lng: 72.8172 },
            startDate: istDateTime(addDays(today, 13), '17:00'),
            endDate: istDateTime(addDays(today, 13), '22:00'),
            capacity: 3000,
            attendeesCount: 870,
            ticketPrice: 0,
        }),
        pune({
            title: 'Science Fun Day for Kids',
            slug: 'pune-science-fun-day-kids',
            category: 'KIDS',
            hostName: 'Young Explorers Science Club',
            description: 'Hands-on science stalls for children aged 6 to 12: build a water rocket, make slime, look through a telescope and try simple robotics. One adult per child, please. Snacks and water are available inside.',
            venue: 'Science Park Hall A',
            address: 'Chinchwad, Pune',
            pincode: '411019',
            location: { lat: 18.6400, lng: 73.7934 },
            startDate: istDateTime(addDays(today, 6), '10:00'),
            endDate: istDateTime(addDays(today, 6), '15:00'),
            capacity: 200,
            attendeesCount: 64,
            ticketPrice: 99,
        }),
        nashik({
            title: 'Ghat Clean-up Drive before the Snan',
            slug: 'ghat-cleanup-drive',
            category: 'SEVA',
            hostName: 'Clean Godavari Volunteers',
            description: 'Join volunteers to clean the ghats and riverbanks between Ramkund and Tapovan before the snan days. Gloves, bags and water are provided; wear closed shoes. Every volunteer gets a seva certificate.',
            venue: 'Tapovan Ghat meeting point',
            address: 'Tapovan, Panchavati, Nashik',
            pincode: '422003',
            location: { lat: 20.0098, lng: 73.8056 },
            startDate: istDateTime(addDays(today, 3), '07:00'),
            endDate: istDateTime(addDays(today, 3), '10:00'),
            capacity: 150,
            attendeesCount: 58,
            ticketPrice: 0,
            minAge: 12,
        }),
    ];
    for (const e of variety) await Event.create(e);

    // Public events at the other yatras, on their real festival days
    const wariPub = (o) => pub({ city: 'Pandharpur', state: 'Maharashtra', ...o });
    const rathPub = (o) => pub({ city: 'Puri', state: 'Odisha', ...o });
    await Event.create(wariPub({
        title: 'Ringan Darshan Seating at Wakhari',
        slug: 'wakhari-ringan-seating',
        category: 'SPIRITUAL',
        description: 'Shaded seating on the edge of the Wakhari ringan ground to watch the horses of the palkhi run the sacred circle, the last ringan before Pandharpur. Water, a rain sheet and a guide who explains each step of the ceremony.',
        venue: 'Wakhari Palkhi Tal, Stand B',
        address: 'Wakhari, Pandharpur',
        pincode: '413304',
        location: { lat: 17.7032, lng: 75.3531 },
        startDate: istDateTime('2027-07-13', '09:00'),
        endDate: istDateTime('2027-07-13', '13:00'),
        capacity: 300,
        attendeesCount: 84,
        ticketPrice: 49,
    }));
    await Event.create(wariPub({
        title: 'Abhang Kirtan Sandhya by the Chandrabhaga',
        slug: 'chandrabhaga-kirtan-sandhya',
        category: 'MUSIC',
        description: 'An evening of abhangs of Sant Tukaram and Sant Dnyaneshwar sung by Warkari kirtankars with taal and mridang, on the eve of Ashadhi Ekadashi. Seating on mats; please remove footwear at the entrance.',
        venue: 'Chandrabhaga Ghat, Kirtan Mandap',
        address: 'Chandrabhaga Ghat, Pandharpur',
        pincode: '413304',
        location: { lat: 17.6773, lng: 75.3328 },
        startDate: istDateTime('2027-07-13', '19:00'),
        endDate: istDateTime('2027-07-13', '22:00'),
        capacity: 500,
        attendeesCount: 212,
        ticketPrice: 0,
    }));
    await Event.create(rathPub({
        title: 'Rath Yatra Viewing Gallery, Bada Danda',
        slug: 'bada-danda-viewing-gallery',
        category: 'SPIRITUAL',
        description: 'Reserved seats in a covered gallery on Bada Danda to watch Taladhwaja, Darpadalana and Nandighosa being pulled towards Gundicha. Drinking water, first aid and a separate exit lane. Arrive by 11 am; gates close when the chariots start moving.',
        venue: 'Bada Danda Gallery 3, near Marichi Kote',
        address: 'Grand Road, Puri',
        pincode: '752001',
        location: { lat: 19.8077, lng: 85.8237 },
        startDate: istDateTime('2027-07-05', '11:00'),
        endDate: istDateTime('2027-07-05', '19:00'),
        capacity: 250,
        attendeesCount: 101,
        ticketPrice: 299,
    }));
    await Event.create(rathPub({
        title: 'Suna Besha Evening Darshan Walk',
        slug: 'suna-besha-darshan-walk',
        category: 'HERITAGE_WALK',
        description: 'A guided walk to see the deities on their chariots in gold ornaments on Suna Besha evening, with a local guide who explains the rituals and the history of the Shree Mandir. Small groups; wear light clothes and carry water.',
        venue: 'Singhadwara (Lion Gate)',
        address: 'Shree Jagannath Temple, Puri',
        pincode: '752001',
        location: { lat: 19.8048, lng: 85.8180 },
        startDate: istDateTime('2027-07-14', '17:00'),
        endDate: istDateTime('2027-07-14', '20:00'),
        capacity: 40,
        attendeesCount: 9,
        ticketPrice: 99,
    }));
    await Event.create({
        title: 'Simhastha Infrastructure & CSR Summit',
        slug: 'simhastha-csr-summit',
        kind: 'CORPORATE',
        description: 'Invite-only summit for CSR partners supporting sanitation, water and transit for the Kumbh.',
        city: 'Nashik',
        venue: 'Convention Hall, Gangapur Road',
        companyName: 'Sahyadri Infra Pvt Ltd',
        accessCode: CORPORATE_CODE,
        startDate: istDateTime(addDays(today, 7), '09:30'),
        endDate: istDateTime(addDays(today, 7), '18:00'),
        sessions: [
            { code: 'KEYNOTE', title: 'Keynote: Planning for 5 crore pilgrims', kind: 'SESSION', time: '10:00' },
            { code: 'PANEL', title: 'Panel: Water & sanitation at scale', kind: 'SESSION', time: '11:30' },
            { code: 'LUNCH', title: 'Networking lunch', kind: 'MEAL', time: '13:00' },
            { code: 'WORKSHOP', title: 'Workshop: Crowd-flow modelling', kind: 'SESSION', time: '15:00' },
        ],
        organizerId: corporateAdmin._id,
        organiserName: 'Sahyadri Infra Pvt Ltd',
        organiserVerified: true,
    });

    // ---------- Organisations hosting their own events (verified by the Super Admin) ----------
    // An Event Host (public events), an Organisation Host (public + campus events), one request
    // waiting in the Super Admin's queue and one that was not approved (the applicant sees why).
    const monthAgo = new Date(Date.now() - 40 * 86400000);
    const [eventHost, orgHost, hostApplicant, hostRejected] = await User.insertMany([
        mk('Kavita Joshi', '9000000010', 'EVENT_HOST', { organisationName: 'Nashik Sanskriti Manch', createdAt: monthAgo }),
        mk('Dr. Anil Gaikwad', '9000000011', 'ORG_HOST', { organisationName: 'Godavari College of Arts and Science', createdAt: monthAgo }),
        mk('Sister Mary Thomas', '9000000012', 'USER', { createdAt: monthAgo }),
        mk('Vikram Shinde', '9000000013', 'USER'),
    ]);
    const certificate = demoDocument('Registration certificate - DEMO', 'Sample document seeded for the CrowdGrid demonstration.');
    const hostApp = (o) => ({
        contactCountryCode: '91',
        document: { data: certificate, contentType: 'application/pdf', size: certificate.length },
        ...o,
    });
    await HostApplication.insertMany([
        hostApp({
            applicantId: eventHost._id, kind: 'PUBLIC', orgName: 'Nashik Sanskriti Manch', orgType: 'CULTURAL',
            idType: 'REG', idNumber: 'MAH/NSK/1442/2009', idCheck: 'UNCHECKED', city: 'Nashik',
            contactName: 'Kavita Joshi', contactPhone: '9000000010', contactEmail: 'kavita@sanskritimanch.org', website: 'https://sanskritimanch.org',
            expectedSize: 500, description: 'Cultural trust running bhajan evenings, folk music and heritage walks in Nashik.',
            status: 'APPROVED', reviewedBy: superAdmin._id, reviewedAt: new Date(), reviewNote: 'Called the trust office; certificate matches the charity commissioner record',
            activeIdKey: 'MAHNSK14422009',
        }),
        hostApp({
            applicantId: orgHost._id, kind: 'BOTH', orgName: 'Godavari College of Arts and Science', orgType: 'EDUCATION',
            idType: 'AISHE', idNumber: 'C-41234', idCheck: 'VALID', city: 'Nashik',
            contactName: 'Dr. Anil Gaikwad', contactPhone: '9000000011', contactEmail: 'principal@godavaricollege.edu.in', website: 'https://godavaricollege.edu.in',
            expectedSize: 1200, description: 'Public lectures and the annual fest for the city, and seminars on campus for students and staff.',
            status: 'APPROVED', reviewedBy: superAdmin._id, reviewedAt: new Date(), reviewNote: 'AISHE code and certificate checked',
            activeIdKey: 'C41234',
        }),
        hostApp({
            applicantId: hostApplicant._id, kind: 'BOTH', orgName: 'Prerana Seva Foundation', orgType: 'CHARITY',
            idType: 'DARPAN', idNumber: 'MH/2021/0291234', idCheck: 'VALID', city: 'Nashik',
            contactName: 'Sister Mary Thomas', contactPhone: '9000000012', contactEmail: 'office@preranaseva.org', website: 'https://preranaseva.org',
            expectedSize: 300, description: 'Free health camps for pilgrims, and volunteer training days for our own members.',
            pendingFor: hostApplicant._id, activeIdKey: 'MH20210291234',
        }),
        hostApp({
            applicantId: hostRejected._id, kind: 'PUBLIC', orgName: 'Shinde Events and Tours', orgType: 'COMPANY',
            idType: 'UDYAM', idNumber: 'UDYAM-MH-12-0012345', idCheck: 'VALID', city: 'Nashik',
            contactName: 'Vikram Shinde', contactPhone: '9000000013', contactEmail: 'vikramshinde.events@gmail.com',
            expectedSize: 2000, description: 'Ghat darshan tours and evening events for pilgrim groups.',
            status: 'REJECTED', reviewedBy: superAdmin._id, reviewedAt: new Date(), rejectionReason: 'The Udyam certificate is for a different business name. Apply again with your own certificate.',
        }),
    ]);
    // The public events above were created before the hosts existed: they belong to these organisations
    const handOver = async (slugs, host, org, phone) =>
        Event.updateMany({ slug: { $in: slugs } }, { $set: { organizerId: host._id, organiserName: org, organiserVerified: true, hostName: org, contactCountryCode: '91', contactPhone: phone } });
    await handOver(['panchavati-heritage-walk'], orgHost, 'Godavari College of Arts and Science', '9000000011');
    await Event.updateMany({ kind: 'PUBLIC', organizerId: authority._id }, { $set: { organizerId: eventHost._id, organiserName: 'Nashik Sanskriti Manch', organiserVerified: true, hostName: 'Nashik Sanskriti Manch', contactCountryCode: '91', contactPhone: '9000000010' } });
    const hosted = (host, org, o) => ({ city: 'Nashik', state: 'Maharashtra', organizerId: host._id, organiserName: org, organiserVerified: true, attendeesCount: 0, ...o });
    await Event.create(hosted(eventHost, 'Nashik Sanskriti Manch', {
        kind: 'PUBLIC', title: 'Lokgeet Sandhya: Folk Songs of the Godavari', slug: 'lokgeet-sandhya-godavari',
        category: 'MUSIC', hostName: 'Nashik Sanskriti Manch', contactCountryCode: '91', contactPhone: '9000000010',
        description: 'An evening of Marathi folk songs (ovi, bharud and abhang) about the river and the yatra, sung by village mandals. Open-air seating on durries; carry a shawl.',
        venue: 'Golf Club Ground, open-air stage', address: 'Golf Club Ground, Nashik', pincode: '422002',
        startDate: istDateTime(addDays(today, 4), '18:00'), endDate: istDateTime(addDays(today, 4), '21:00'),
        capacity: 150, attendeesCount: 21, ticketPrice: 0,
    }));
    await Event.create(hosted(orgHost, 'Godavari College of Arts and Science', {
        kind: 'PUBLIC', title: 'Public Lecture: The History of the Simhastha', slug: 'lecture-history-simhastha',
        category: 'EXHIBITION', hostName: 'Godavari College of Arts and Science', contactCountryCode: '91', contactPhone: '9000000011',
        description: 'The department of history traces the Kumbh at Nashik from the Peshwa records to today, with old maps and photographs. Free, open to everyone; seats on a first-come basis.',
        venue: 'College auditorium', address: 'College Road, Nashik', pincode: '422005',
        startDate: istDateTime(addDays(today, 6), '11:00'), endDate: istDateTime(addDays(today, 6), '13:00'),
        capacity: 200, attendeesCount: 34, ticketPrice: 0,
    }));
    // A full year of public events (January to December 2027), then the capacity rule:
    // concerts seat 600-700, every other public event 60-70 (demo headcounts are scaled to fit)
    await addYearEvents(Event, { organizerId: eventHost._id, organiserName: 'Nashik Sanskriti Manch', organiserVerified: true, hostName: 'Nashik Sanskriti Manch', contactCountryCode: '91', contactPhone: '9000000010' });
    await normaliseCapacities(Event, { fitAttendees: true });
    const campusCode = String(require('crypto').randomInt(100000, 1000000));
    await Event.create(hosted(orgHost, 'Godavari College of Arts and Science', {
        kind: 'CORPORATE', title: 'Crowd Safety Volunteer Training (students)', slug: 'campus-crowd-safety-training',
        companyName: 'Godavari College of Arts and Science', accessCode: campusCode, venue: 'Seminar hall, Block B',
        description: 'For NSS and NCC students volunteering at the Kumbh: crowd flow, first response and lost-child drills.',
        startDate: istDateTime(addDays(today, 8), '10:00'), endDate: istDateTime(addDays(today, 8), '16:00'),
        sessions: [
            { code: 'FLOW', title: 'How crowds move at the ghats', kind: 'SESSION', time: '10:00' },
            { code: 'DRILL', title: 'Lost-child drill', kind: 'SESSION', time: '11:30' },
            { code: 'LUNCH', title: 'Lunch', kind: 'MEAL', time: '13:00' },
            { code: 'FIRSTAID', title: 'First response with the medical team', kind: 'SESSION', time: '14:00' },
        ],
    }));

    // ---------- Providers ----------
    const [ramSeva, annadan, nmc] = await Provider.insertMany([
        {
            name: 'Shri Ram Seva Trust', type: 'TRUST', eventId: simhastha._id, adminUserId: ngoAdmin._id,
            registrationNumber: 'MH/NSK/TR/1187', contactPhone: '9000000003', verificationStatus: 'VERIFIED',
            verifiedBy: authority._id, verifiedAt: new Date(), description: 'Dharamshalas and tent camps around Ramkund and Panchavati.',
        },
        {
            name: 'Akhil Bharatiya Annadan Samiti', type: 'NGO', eventId: simhastha._id, adminUserId: ngoAdmin2._id,
            registrationNumber: 'MH/NGO/2290', contactPhone: '9000000008', verificationStatus: 'VERIFIED',
            verifiedBy: authority._id, verifiedAt: new Date(), description: 'Community kitchens serving free langar.',
        },
        {
            name: 'Nashik Municipal Seva Camps', type: 'GOVT', eventId: simhastha._id, adminUserId: superAdmin._id,
            contactPhone: '9000000002', verificationStatus: 'VERIFIED', verifiedBy: superAdmin._id, verifiedAt: new Date(),
            description: 'Government senior dormitories and transit camps.',
        },
    ]);
    await Provider.create({
        name: 'Godavari Yuva Mandal', type: 'NGO', eventId: simhastha._id, adminUserId: applicant._id,
        registrationNumber: 'MH/NGO/4471', contactPhone: '9000000009', description: 'Youth group offering family tents near Tapovan.',
    });
    // Requested by the team: Vivekananda Kendra as a verified seva organisation for Simhastha
    await Provider.create({
        name: 'Vivekananda Kendra', type: 'NGO', eventId: simhastha._id, adminUserId: superAdmin._id,
        contactPhone: '9000000001', verificationStatus: 'VERIFIED', verifiedBy: authority._id, verifiedAt: new Date(),
        description: 'Seva volunteers for crowd guidance, first aid and annadanam.',
    });
    await User.updateOne({ _id: ngoAdmin._id }, { providerId: ramSeva._id });
    await User.updateOne({ _id: ngoAdmin2._id }, { providerId: annadan._id });
    await User.updateOne({ _id: volunteer._id }, { providerId: ramSeva._id });

    // ---------- Lodging ----------
    const L = (provider, name, sector, category, beds, available, km, amenities, lat, lng, price = 0) => ({
        eventId: simhastha._id, providerId: provider._id, name, sector, category, totalBeds: beds, heldBeds: beds - available, // `available` = beds bookable online each night
        distanceToGhatKm: km, amenities, location: { lat, lng }, pricePerNight: price,
    });
    const lodgings = await Lodging.insertMany([
        L(ramSeva, 'Ramkund Dharamshala', SECTORS.RAMKUND, 'DHARAMSHALA', 120, 28, 0.3, ['Drinking Water', 'Western Toilets', 'Luggage Locker'], 20.0059, 73.7897, 100),
        L(ramSeva, 'Panchavati Tent City - Block A', SECTORS.PANCHAVATI, 'FAMILY_TENT', 400, 212, 0.9, ['Drinking Water', 'Bio-Toilets', 'Charging Point'], 20.0081, 73.7951),
        L(ramSeva, 'Kalaram Ashram Hall', SECTORS.PANCHAVATI, 'ASHRAM', 80, 2, 0.6, ['Drinking Water', 'Western Toilets', 'Medical Tent'], 20.0072, 73.7934),
        L(ramSeva, 'Tapovan Free Seva Camp', SECTORS.TAPOVAN, 'FREE_CAMP', 600, 0, 1.4, ['Drinking Water', 'Bio-Toilets'], 20.011, 73.807),
        L(nmc, 'NMC Senior Citizens Dormitory', SECTORS.RAMKUND, 'SENIOR_DORM', 150, 64, 0.5, ['Drinking Water', 'Western Toilets', 'Medical Tent', 'Wheelchair Access'], 20.0049, 73.7881),
        L(nmc, 'Nashik Road Transit Camp', SECTORS.NASHIK_ROAD, 'FREE_CAMP', 800, 545, 7.8, ['Drinking Water', 'Bio-Toilets', 'Luggage Locker'], 19.948, 73.841),
        L(nmc, 'Kushavarta Pilgrim Shelter', SECTORS.TRIMBAK, 'DHARAMSHALA', 200, 37, 0.2, ['Drinking Water', 'Western Toilets'], 19.9322, 73.5309, 50),
        L(nmc, 'Trimbak Family Tents', SECTORS.TRIMBAK, 'FAMILY_TENT', 300, 141, 1.1, ['Drinking Water', 'Bio-Toilets', 'Charging Point'], 19.9365, 73.5274),
    ]);

    // Beds held offline for walk-in pilgrims get numbers too (bookingId null, every night),
    // so online bookings receive the next free tent / bed numbers.
    await BedAssignment.insertMany(
        lodgings.flatMap((l) => Array.from({ length: l.heldBeds }, (_, i) => ({ lodgingId: l._id, bedNo: i + 1, bookingId: null, date: null })))
    );

    // ---------- Food ----------
    const centers = await FoodCenter.insertMany([
        { eventId: simhastha._id, providerId: annadan._id, name: 'Godavari Langar', sector: SECTORS.RAMKUND, menu: ['Poha', 'Dal-Rice', 'Chapati-Bhaji', 'Kheer'], diet: 'Pure vegetarian', location: { lat: 20.0065, lng: 73.7905 } },
        { eventId: simhastha._id, providerId: annadan._id, name: 'Tapovan Annachhatra', sector: SECTORS.TAPOVAN, menu: ['Upma', 'Khichdi', 'Puri-Bhaji'], diet: 'Satvik (no onion, no garlic)', location: { lat: 20.0105, lng: 73.806 } },
        { eventId: simhastha._id, providerId: ramSeva._id, name: 'Ram Seva Bhojanalaya', sector: SECTORS.PANCHAVATI, menu: ['Sabudana Khichdi', 'Varan-Bhaat', 'Zunka-Bhakri'], diet: 'Maharashtrian thali, pure vegetarian', location: { lat: 20.0077, lng: 73.7942 } },
        { eventId: simhastha._id, providerId: nmc._id, name: 'Kushavarta Community Kitchen', sector: SECTORS.TRIMBAK, menu: ['Poha', 'Dal-Rice', 'Chapati'], diet: 'Pure vegetarian', location: { lat: 19.9318, lng: 73.5315 } },
    ]);
    // What each kitchen serves at each meal (shown on the Food tab and on the token)
    const MENUS = {
        'Godavari Langar': { BREAKFAST: ['Poha', 'Jalebi', 'Masala chai'], LUNCH: ['Dal-Rice', 'Chapati', 'Aloo-Bhaji', 'Kheer'], DINNER: ['Khichdi', 'Kadhi', 'Papad'] },
        'Tapovan Annachhatra': { BREAKFAST: ['Upma', 'Banana', 'Chai'], LUNCH: ['Puri-Bhaji', 'Rice', 'Moong dal'], DINNER: ['Khichdi', 'Lauki sabzi', 'Buttermilk'] },
        'Ram Seva Bhojanalaya': { BREAKFAST: ['Sabudana Khichdi', 'Chai'], LUNCH: ['Varan-Bhaat', 'Chapati', 'Zunka', 'Shrikhand'], DINNER: ['Zunka-Bhakri', 'Thecha', 'Masale-bhaat'] },
        'Kushavarta Community Kitchen': { BREAKFAST: ['Poha', 'Chai'], LUNCH: ['Dal-Rice', 'Chapati', 'Mix veg'], DINNER: ['Khichdi', 'Chapati', 'Dal'] },
    };
    const slots = [];
    const capacities = { BREAKFAST: 800, LUNCH: 1200, DINNER: 1000 };
    for (let d = 0; d < 7; d++) {
        const date = addDays(today, d);
        for (const c of centers.filter((x) => String(x.eventId) === String(simhastha._id))) {
            for (const meal of Object.keys(MEALS)) {
                const capacity = capacities[meal];
                // Today's slots look busy; Godavari Langar lunch shows the "340 / 1200" example
                let remaining = capacity;
                if (d === 0) remaining = c.name === 'Godavari Langar' && meal === 'LUNCH' ? 340 : Math.round(capacity * 0.45);
                if (d === 0 && c.name === 'Tapovan Annachhatra' && meal === 'DINNER') remaining = 0;
                slots.push({ foodCenterId: c._id, eventId: simhastha._id, date, meal, startTime: MEALS[meal].start, endTime: MEALS[meal].end, capacity, remaining, menu: MENUS[c.name]?.[meal] || c.menu });
            }
        }
    }
    await FoodSlot.insertMany(slots);

    // ---------- Transit ----------
    const routes = await TransitRoute.insertMany([
        {
            eventId: simhastha._id, name: 'E-Shuttle S1', kind: 'SHUTTLE', origin: 'Adgaon Parking', destination: 'Ramkund Ghat',
            vehicleType: 'Battery E-Rickshaw', frequencyMins: 10, firstDeparture: '04:00', lastDeparture: '23:00', fare: 0, boardingGate: 'Gate A2',
            checkpoints: [
                { name: 'Adgaon Parking', type: 'STOP', lat: 20.034, lng: 73.836 },
                { name: 'Tapovan Chowk', type: 'STOP', lat: 20.0115, lng: 73.8075 },
                { name: 'Water point - Kapila Bridge', type: 'WATER', lat: 20.0095, lng: 73.8 },
                { name: 'Ramkund Ghat', type: 'GHAT', lat: 20.0059, lng: 73.7897 },
            ],
        },
        {
            eventId: simhastha._id, name: 'Govt Feeder Bus F4', kind: 'SHUTTLE', origin: 'Nashik Road Station', destination: 'Panchavati',
            vehicleType: 'Govt Feeder Bus', frequencyMins: 15, firstDeparture: '05:00', lastDeparture: '22:30', fare: 10, boardingGate: 'Platform 1 exit, Bay 3',
            checkpoints: [
                { name: 'Nashik Road Station', type: 'STOP', lat: 19.948, lng: 73.841 },
                { name: 'Dwarka Circle', type: 'STOP', lat: 19.9935, lng: 73.7995 },
                { name: 'Ambulance halt - Dwarka', type: 'AMBULANCE', lat: 19.994, lng: 73.799 },
                { name: 'Panchavati Karanja', type: 'STOP', lat: 20.0081, lng: 73.7951 },
            ],
        },
        {
            eventId: simhastha._id, name: 'Trimbak Ghat Link T2', kind: 'SHUTTLE', origin: 'Trimbak Bus Stand', destination: 'Kushavarta Kund',
            vehicleType: 'Battery E-Rickshaw', frequencyMins: 8, firstDeparture: '03:30', lastDeparture: '23:30', fare: 0, boardingGate: 'Stand gate 2',
            checkpoints: [
                { name: 'Trimbak Bus Stand', type: 'STOP', lat: 19.934, lng: 73.528 },
                { name: 'Bio-toilets block', type: 'TOILET', lat: 19.9332, lng: 73.5295 },
                { name: 'Kushavarta Kund', type: 'GHAT', lat: 19.9322, lng: 73.5309 },
            ],
        },
        {
            eventId: simhastha._id, name: 'Nagar Pradakshina Route', kind: 'PROCESSION', origin: 'Kalaram Mandir', destination: 'Ramkund',
            vehicleType: 'On foot', checkpoints: [
                { name: 'Kalaram Mandir', type: 'STOP', lat: 20.0074, lng: 73.7939 },
                { name: 'Water stall - Sita Gufa', type: 'WATER', lat: 20.0083, lng: 73.7962 },
                { name: 'Ambulance halt - Ganga Ghat', type: 'AMBULANCE', lat: 20.0063, lng: 73.7915 },
                { name: 'Bio-toilets - Ganga Ghat', type: 'TOILET', lat: 20.0061, lng: 73.7909 },
                { name: 'Ramkund', type: 'GHAT', lat: 20.0059, lng: 73.7897 },
            ],
        },
    ]);

    // ---------- Walking lanes the control room has already marked (safest route) ----------
    await LaneStatus.insertMany(SEED_STATUS.map((l) => ({ ...l, eventId: simhastha._id, updatedBy: authority._id })));

    // ---------- Other yatras: Pandharpur Wari and Puri Rath Yatra (same services as Kumbh) ----------
    // Kept out of the Kumbh demo history above; demo data, names are illustrative.
    const [wariSeva, puriSeva] = await Provider.insertMany([
        {
            name: 'Pandharpur Warkari Seva Mandal', type: 'TRUST', eventId: wari._id, adminUserId: superAdmin._id,
            contactPhone: '9000000002', verificationStatus: 'VERIFIED', verifiedBy: authority._id, verifiedAt: new Date(),
            description: 'Dharamshalas, tent camps and annadanam for Warkaris arriving with the palkhis.',
        },
        {
            name: 'Puri Rath Yatra Seva Samiti', type: 'TRUST', eventId: rath._id, adminUserId: superAdmin._id,
            contactPhone: '9000000002', verificationStatus: 'VERIFIED', verifiedBy: authority._id, verifiedAt: new Date(),
            description: 'Shelters, bhog kitchens and shuttles along Bada Danda and to Gundicha Temple.',
        },
    ]);
    const Lx = (event, provider, name, sector, category, beds, available, km, amenities, lat, lng, price = 0) => ({
        eventId: event._id, providerId: provider._id, name, sector, category, totalBeds: beds, heldBeds: beds - available, // `available` = beds bookable online each night
        distanceToGhatKm: km, amenities, location: { lat, lng }, pricePerNight: price,
    });
    const otherLodgings = await Lodging.insertMany([
        Lx(wari, wariSeva, 'Chandrabhaga Ghat Dharamshala', 'Chandrabhaga Ghat', 'DHARAMSHALA', 150, 60, 0.3, ['Drinking Water', 'Western Toilets', 'Luggage Locker'], 17.6745, 75.3323, 80),
        Lx(wari, wariSeva, 'Wakhari Warkari Tent Camp', 'Wakhari Palkhi Tal', 'FREE_CAMP', 500, 310, 4.5, ['Drinking Water', 'Bio-Toilets'], 17.703, 75.353),
        Lx(wari, wariSeva, 'Temple Precinct Family Tents', 'Temple Precinct', 'FAMILY_TENT', 300, 120, 1.2, ['Drinking Water', 'Bio-Toilets', 'Charging Point'], 17.67, 75.32),
        Lx(rath, puriSeva, 'Bada Danda Dharamshala', 'Bada Danda', 'DHARAMSHALA', 120, 45, 0.4, ['Drinking Water', 'Western Toilets', 'Medical Tent'], 19.807, 85.822, 100),
        Lx(rath, puriSeva, 'Swargadwar Pilgrim Shelter', 'Swargadwar', 'FREE_CAMP', 400, 230, 1.6, ['Drinking Water', 'Bio-Toilets'], 19.7985, 85.826),
        Lx(rath, puriSeva, 'Gundicha Family Tents', 'Gundicha Temple', 'FAMILY_TENT', 250, 90, 2.8, ['Drinking Water', 'Bio-Toilets', 'Charging Point'], 19.813, 85.834),
    ]);
    await BedAssignment.insertMany(
        otherLodgings.flatMap((l) => Array.from({ length: l.heldBeds }, (_, i) => ({ lodgingId: l._id, bedNo: i + 1, bookingId: null, date: null })))
    );
    const otherCenters = await FoodCenter.insertMany([
        { eventId: wari._id, providerId: wariSeva._id, name: 'Vitthal Annachhatra', sector: 'Temple Precinct', menu: ['Pithla-Bhakri', 'Varan-Bhaat'], diet: 'Pure vegetarian, Ekadashi fasting food on request', location: { lat: 17.6793, lng: 75.3308 } },
        { eventId: wari._id, providerId: wariSeva._id, name: 'Wakhari Palkhi Langar', sector: 'Wakhari Palkhi Tal', menu: ['Poha', 'Khichdi'], diet: 'Pure vegetarian', location: { lat: 17.7025, lng: 75.3525 } },
        { eventId: rath._id, providerId: puriSeva._id, name: 'Bada Danda Annadan Kendra', sector: 'Bada Danda', menu: ['Dalma', 'Rice', 'Khechudi'], diet: 'Satvik (no onion, no garlic)', location: { lat: 19.8065, lng: 85.8215 } },
        { eventId: rath._id, providerId: puriSeva._id, name: 'Swargadwar Bhog Kitchen', sector: 'Swargadwar', menu: ['Pakhala', 'Dalma'], diet: 'Pure vegetarian', location: { lat: 19.799, lng: 85.8255 } },
    ]);
    const OTHER_MENUS = {
        'Vitthal Annachhatra': { BREAKFAST: ['Poha', 'Chai'], LUNCH: ['Pithla-Bhakri', 'Varan-Bhaat', 'Amti'], DINNER: ['Khichdi', 'Kadhi'] },
        'Wakhari Palkhi Langar': { BREAKFAST: ['Upma', 'Banana'], LUNCH: ['Khichdi', 'Papad', 'Buttermilk'], DINNER: ['Dal-Rice', 'Bhaji'] },
        'Bada Danda Annadan Kendra': { BREAKFAST: ['Chuda-Dahi', 'Banana'], LUNCH: ['Rice', 'Dalma', 'Khechudi'], DINNER: ['Khechudi', 'Saag'] },
        'Swargadwar Bhog Kitchen': { BREAKFAST: ['Pakhala', 'Badi'], LUNCH: ['Rice', 'Dalma', 'Besara'], DINNER: ['Khechudi', 'Dalma'] },
    };
    // Meal slots for the first four days of each yatra (the Food tab shows those until it starts)
    const otherSlots = [];
    for (const c of otherCenters) {
        const ev = String(c.eventId) === String(wari._id) ? wari : rath;
        const first = istDate(ev.startDate) > today ? istDate(ev.startDate) : today;
        for (let d = 0; d < 4; d++) {
            for (const meal of Object.keys(MEALS)) {
                otherSlots.push({ foodCenterId: c._id, eventId: ev._id, date: addDays(first, d), meal, startTime: MEALS[meal].start, endTime: MEALS[meal].end, capacity: capacities[meal], remaining: capacities[meal], menu: OTHER_MENUS[c.name][meal] });
            }
        }
    }
    await FoodSlot.insertMany(otherSlots);
    await TransitRoute.insertMany([
        {
            eventId: wari._id, name: 'Palkhi Shuttle P1', kind: 'SHUTTLE', origin: 'Wakhari Palkhi Tal', destination: 'Chandrabhaga Ghat',
            vehicleType: 'Battery E-Rickshaw', frequencyMins: 10, firstDeparture: '04:00', lastDeparture: '23:00', fare: 0, boardingGate: 'Wakhari gate 1',
            checkpoints: [
                { name: 'Wakhari Palkhi Tal', type: 'STOP', lat: 17.703, lng: 75.353 },
                { name: 'Water point - Isbavi', type: 'WATER', lat: 17.69, lng: 75.34 },
                { name: 'Chandrabhaga Ghat', type: 'GHAT', lat: 17.6745, lng: 75.3323 },
            ],
        },
        {
            eventId: wari._id, name: 'Pandharpur Bus Stand Link B2', kind: 'SHUTTLE', origin: 'Pandharpur Bus Stand', destination: 'Vitthal Mandir',
            vehicleType: 'MSRTC Feeder Bus', frequencyMins: 15, firstDeparture: '05:00', lastDeparture: '22:00', fare: 10, boardingGate: 'Bay 4',
            checkpoints: [
                { name: 'Pandharpur Bus Stand', type: 'STOP', lat: 17.6825, lng: 75.3245 },
                { name: 'Vitthal Mandir', type: 'STOP', lat: 17.6793, lng: 75.3308 },
            ],
        },
        {
            eventId: rath._id, name: 'Rath Yatra Shuttle R1', kind: 'SHUTTLE', origin: 'Puri Bus Stand', destination: 'Bada Danda',
            vehicleType: 'Battery E-Rickshaw', frequencyMins: 8, firstDeparture: '04:30', lastDeparture: '23:00', fare: 0, boardingGate: 'Stand gate 2',
            checkpoints: [
                { name: 'Puri Bus Stand', type: 'STOP', lat: 19.8115, lng: 85.8255 },
                { name: 'Bada Danda', type: 'STOP', lat: 19.807, lng: 85.822 },
            ],
        },
        {
            eventId: rath._id, name: 'Gundicha Link G2', kind: 'SHUTTLE', origin: 'Swargadwar', destination: 'Gundicha Temple',
            vehicleType: 'Govt Feeder Bus', frequencyMins: 15, firstDeparture: '05:00', lastDeparture: '22:30', fare: 10, boardingGate: 'Swargadwar stop',
            checkpoints: [
                { name: 'Swargadwar', type: 'STOP', lat: 19.7985, lng: 85.826 },
                { name: 'Ambulance halt - Bada Danda', type: 'AMBULANCE', lat: 19.808, lng: 85.8265 },
                { name: 'Gundicha Temple', type: 'STOP', lat: 19.813, lng: 85.834 },
            ],
        },
    ]);

    // ---------- Volunteers ----------
    // Volunteers register with a photo ID (only the last 4 characters are kept); the District Control Room
    // approves them and checks the card in person before the first duty.
    const idCard = demoDocument('Photo ID card - DEMO', 'Sample ID seeded for the CrowdGrid demonstration.');
    const card = { data: idCard, contentType: 'application/pdf', size: idCard.length };
    const approvedApp = await VolunteerApplication.create({
        userId: volunteer._id, eventId: simhastha._id, providerId: ramSeva._id, domain: 'CROWD_CONTROL',
        sector: SECTORS.RAMKUND, dates: [today, addDays(today, 1)], status: 'APPROVED', reviewedBy: authority._id, reviewedAt: new Date(),
        idType: 'VOTER', idLast4: '7731', idDocument: card, idVerifiedAt: new Date(), idVerifiedBy: authority._id,
    });
    await VolunteerApplication.create({
        userId: pilgrim2._id, eventId: simhastha._id, providerId: ramSeva._id, domain: 'FIRST_AID',
        sector: SECTORS.PANCHAVATI, dates: [addDays(today, 2)], note: 'Trained in basic first aid (Red Cross certificate).',
        idType: 'DL', idLast4: '0423', idDocument: card,
    });
    await Pass.create({
        type: 'VOLUNTEER', userId: volunteer._id, eventId: simhastha._id, providerId: ramSeva._id, refId: approvedApp._id,
        title: 'Seva Volunteer - Crowd Marshalling', subtitle: `${simhastha.title} - ${SECTORS.RAMKUND}`,
        details: { name: volunteer.name, domain: 'Crowd Marshalling', sector: SECTORS.RAMKUND, trust: ramSeva.name },
        validFrom: new Date(), validUntil: simhastha.endDate, singleUse: false, nonce: passToken.newNonce(),
        dedupeKey: `VOLUNTEER:${simhastha._id}:${volunteer._id}`,
    });

    // ---------- Safety ----------
    await SosIncident.create({
        userId: pilgrim2._id, eventId: simhastha._id, type: 'MEDICAL', message: 'Elderly man fainted near the steps',
        location: { lat: 20.0062, lng: 73.7902, accuracy: 18 }, locationHistory: [{ lat: 20.0062, lng: 73.7902, at: new Date() }],
        status: 'OPEN',
    });
    await LostFoundReport.insertMany([
        {
            eventId: simhastha._id, kind: 'FOUND', personName: 'Unknown (says name is Gopal)', age: 7, gender: 'MALE',
            description: 'Speaks Marathi, knows his village is near Sinnar', clothes: 'Yellow t-shirt, blue shorts',
            lastSeenAt: 'Ramkund steps', currentlyAt: 'Police help post, Ramkund (Sector 1)', contactPhone: '112', reportedBy: authority._id,
        },
        {
            eventId: simhastha._id, kind: 'FOUND', personName: 'Kamalabai', age: 72, gender: 'FEMALE',
            description: 'Hard of hearing, from Nanded district', clothes: 'Green nauvari saree',
            lastSeenAt: 'Tapovan shuttle stop', currentlyAt: 'NMC Senior Citizens Dormitory, Sector 1', contactPhone: '9000000002', reportedBy: volunteer._id,
        },
        {
            eventId: simhastha._id, kind: 'MISSING', personName: 'Vitthal Shinde', age: 64, gender: 'MALE',
            description: 'Grey beard, walks with a stick', clothes: 'White dhoti-kurta, orange gamcha',
            lastSeenAt: 'Panchavati Karanja bus stop', contactPhone: '9000000006', reportedBy: pilgrim._id,
        },
    ]);

    // ---------- Simulated history for the analytics dashboard (skip with SEED_HISTORY=0) ----------
    if (process.env.SEED_HISTORY !== '0') {
        console.log('Adding 14 days of simulated demo history for the analytics charts...');
        const history = buildHistory({ event: simhastha, lodgings, centers, routes, volunteer, passwordHash }, { days: 14 });
        console.log(`  ${await insertHistory({ User, Pass, Order, SosIncident }, history)} (demo pilgrims use phones 7000000001-7000000060)`);
    }

    // Link camps and kitchens to their junction on the walking map (crowd signal for safe routes).
    // Names are matched ONCE here; after that, passes carry the junction id, so renaming a camp is safe.
    for (const node of require('../modules/route/network.nashik').NODES) {
        for (const place of node.places || []) {
            await Lodging.updateMany({ eventId: simhastha._id, name: place }, { $set: { routeNode: node.id } });
            await FoodCenter.updateMany({ eventId: simhastha._id, name: place }, { $set: { routeNode: node.id } });
        }
    }

    // Seats per trip by vehicle (a day's capacity = seats x departures that day)
    await TransitRoute.updateMany({ vehicleType: /rickshaw/i }, { $set: { seatsPerTrip: 6 } });
    await TransitRoute.updateMany({ vehicleType: /bus/i }, { $set: { seatsPerTrip: 40 } });

    // ---------- Bookings: public events are booked online only ----------
    // Every place taken on a public event is a real ticket in someone's passbook, so the host's list of
    // who booked matches the count shown to visitors. A pool of demo pilgrims (phones 90000301xx) books them.
    const ATTENDEE_NAMES = ['Aarti Kulkarni', 'Rohan Deshpande', 'Snehal Patil', 'Ganesh Shinde', 'Pooja Joshi', 'Vaibhav More', 'Kavya Iyer', 'Sachin Pawar', 'Neha Bhosale', 'Omkar Gaikwad', 'Shruti Nair', 'Aditya Rane', 'Manasi Gokhale', 'Tejas Jadhav', 'Ritu Sharma', 'Prasad Kale', 'Anjali Menon', 'Harsh Thakur', 'Devika Rao', 'Siddharth Chavan', 'Meghna Pillai', 'Yash Salunkhe', 'Isha Kapoor', 'Nikhil Wagh', 'Priyanka Sawant', 'Akash Mane', 'Swati Kadam', 'Rahul Mehta', 'Gauri Phadke', 'Kunal Bendre'];
    const pool = await User.insertMany(ATTENDEE_NAMES.map((name, i) => mk(name, `90000301${String(i).padStart(2, '0')}`, 'USER', { createdAt: monthAgo })));
    const publicEvents = await Event.find({ kind: 'PUBLIC' }).lean();
    const tickets = [];
    for (const ev of publicEvents) {
        // up to 5 people per booking, at most one booking per demo pilgrim per event (30 x 5 = 150 places)
        let left = Math.min(ev.attendeesCount || 0, pool.length * 5);
        let taken = 0;
        for (let i = 0; left > 0 && i < pool.length; i++) {
            const who = pool[(i + ev.title.length) % pool.length];
            const people = Math.min(left, 1 + ((i * 7 + ev.title.length) % 5));
            left -= people;
            taken += people;
            tickets.push({
                type: 'PUBLIC', userId: who._id, eventId: ev._id, refId: ev._id, title: ev.title,
                subtitle: `${ev.venue}, ${ev.city} - Entry ticket`,
                details: { venue: ev.venue, address: ev.address, city: ev.city, startsAt: ev.startDate, people, paid: people * (ev.ticketPrice || 0) },
                validFrom: new Date(new Date(ev.startDate).getTime() - 3600000), validUntil: ev.endDate,
                singleUse: true, nonce: passToken.newNonce(), dedupeKey: `PUBLIC:${ev._id}:${who._id}`,
                createdAt: new Date(Date.now() - ((i * 37) % 240) * 3600000),
            });
        }
        await Event.updateOne({ _id: ev._id }, { $set: { attendeesCount: taken } });
    }
    await Pass.insertMany(tickets);

    // Campus / corporate events: only invited people can claim a badge (by mobile number or email)
    const invite = (phones, emails = []) => [
        ...phones.map((phone) => ({ countryCode: '91', phone, addedAt: new Date() })),
        ...emails.map((email) => ({ email, addedAt: new Date() })),
    ];
    await Event.updateOne({ slug: 'simhastha-csr-summit' }, { $set: { invitees: invite(['9000000006', '9000000007', ...pool.slice(0, 6).map((u) => u.phone)], ['csr.head@sahyadriinfra.example', 'water.panel@example.org']) } });
    await Event.updateOne({ slug: 'campus-crowd-safety-training' }, { $set: { invitees: invite(['9000000006', '9000000009', ...pool.slice(6, 14).map((u) => u.phone)], ['nss.coordinator@godavaricollege.edu.in']) } });

    // ---------- Kitchen services and programmes for pilgrims ----------
    // Recognised once by the Super Admin (Kitchen Manager), then approved per yatra by the District
    // Control Room. Programmes for pilgrims are approved by the control room; pilgrims reserve free places.
    const [kitchenManager, kitchenApplicant] = await User.insertMany([
        mk('Meera Kulkarni', '9000000014', 'KITCHEN_MANAGER', { organisationName: 'Annapurna Annakshetra', createdAt: monthAgo }),
        mk('Harish Bhandari', '9000000015', 'USER', { createdAt: monthAgo }),
    ]);
    const licence = demoDocument('FSSAI licence - DEMO', 'Sample licence seeded for the CrowdGrid demonstration.');
    const licenceDoc = { data: licence, contentType: 'application/pdf', size: licence.length };
    await KitchenApplication.insertMany([
        {
            applicantId: kitchenManager._id, orgName: 'Annapurna Annakshetra', orgType: 'TRUST', idType: 'FSSAI', idNumber: '11524033000417', idCheck: 'VALID',
            city: 'Nashik', contactName: 'Meera Kulkarni', contactCountryCode: '91', contactPhone: '9000000014', mealsPerDay: 3000,
            description: 'Free satvik meals for pilgrims three times a day, run by volunteers since 1998.', document: licenceDoc,
            status: 'APPROVED', reviewedBy: superAdmin._id, reviewedAt: new Date(), activeIdKey: 'FSSAI:11524033000417',
        },
        {
            applicantId: kitchenApplicant._id, orgName: 'Bhandari Langar Seva', orgType: 'COMMUNITY_KITCHEN', idType: 'FSSAI', idNumber: '21524011000932', idCheck: 'VALID',
            city: 'Pune', contactName: 'Harish Bhandari', contactCountryCode: '91', contactPhone: '9000000015', mealsPerDay: 1200,
            description: 'Community langar serving the wari and the Kumbh.', document: licenceDoc,
            pendingFor: kitchenApplicant._id, activeIdKey: 'FSSAI:21524011000932',
        },
    ]);
    const annapurna = await Provider.create({
        name: 'Annapurna Annakshetra', type: 'KITCHEN', eventId: simhastha._id, adminUserId: kitchenManager._id,
        verificationStatus: 'VERIFIED', verifiedBy: authority._id, verifiedAt: new Date(), description: 'Two langar lines near Tapovan.',
    });
    await ServiceRequest.insertMany([
        { organiserId: kitchenManager._id, orgName: 'Annapurna Annakshetra', eventId: simhastha._id, sector: SECTORS.TAPOVAN, mealsPerDay: 2500, note: 'Two langar lines near Tapovan.', status: 'APPROVED', reviewedBy: authority._id, reviewedAt: new Date(), providerId: annapurna._id, openKey: `${kitchenManager._id}:${simhastha._id}` },
        // waiting for the control room: the same kitchen asks to serve at the Pandharpur wari too
        { organiserId: kitchenManager._id, orgName: 'Annapurna Annakshetra', eventId: wari._id, mealsPerDay: 1500, note: 'Annadan at the Wakhari palkhi halt.', openKey: `${kitchenManager._id}:${wari._id}` },
    ]);
    const annapurnaKitchen = await FoodCenter.create({ eventId: simhastha._id, providerId: annapurna._id, name: 'Annapurna Langar', sector: SECTORS.TAPOVAN, menu: ['Khichdi', 'Puri-Bhaji', 'Kadhi'], diet: 'Satvik (no onion, no garlic)', location: { lat: 20.0098, lng: 73.8049 } });
    const kSlots = [];
    for (let d = 0; d < 5; d++) {
        for (const meal of Object.keys(MEALS)) {
            const capacity = { BREAKFAST: 500, LUNCH: 900, DINNER: 700 }[meal];
            kSlots.push({ foodCenterId: annapurnaKitchen._id, eventId: simhastha._id, date: addDays(today, d), meal, startTime: MEALS[meal].start, endTime: MEALS[meal].end, capacity, remaining: d === 0 ? Math.round(capacity * 0.4) : capacity });
        }
    }
    await FoodSlot.insertMany(kSlots);

    const programmeRows = await Programme.insertMany([
        {
            eventId: simhastha._id, organiserId: kitchenManager._id, organiserName: 'Annapurna Annakshetra', title: 'Maha Bhandara at Tapovan', type: 'BHANDARA',
            date: addDays(today, 1), startTime: '12:00', endTime: '15:00', venue: 'Annapurna langar ground, Tapovan', sector: SECTORS.TAPOVAN, capacity: 400,
            description: 'A free feast for pilgrims and sadhus: puri-bhaji, khichdi and kheer. Seating in rows on the ground; carry a water bottle.',
            status: 'APPROVED', reviewedBy: authority._id, reviewedAt: new Date(),
        },
        {
            eventId: simhastha._id, organiserId: kitchenManager._id, organiserName: 'Annapurna Annakshetra', title: 'Free health check for elderly pilgrims', type: 'HEALTH_CAMP',
            date: addDays(today, 2), startTime: '09:00', endTime: '13:00', venue: 'Annapurna tent 2, Tapovan', sector: SECTORS.TAPOVAN, capacity: 120,
            description: 'Blood pressure, sugar and eye checks by volunteer doctors. Bring your medicines list.',
            status: 'APPROVED', reviewedBy: authority._id, reviewedAt: new Date(),
        },
        {
            eventId: simhastha._id, organiserId: orgHost._id, organiserName: 'Godavari College of Arts and Science', title: 'Satsang and kirtan by the college choir', type: 'SATSANG',
            date: addDays(today, 3), startTime: '18:30', endTime: '20:30', venue: 'Panchavati open stage', capacity: 300,
            description: 'An evening of abhangs and bhajans by 40 students. Free; seats on durries.',
        },
    ]);
    // a few pilgrims have already reserved places at the bhandara
    const bhandara = programmeRows[0];
    const reservations = pool.slice(14, 22).map((who, i) => {
        const people = 1 + (i % 4);
        return {
            type: 'PROGRAMME', userId: who._id, eventId: simhastha._id, refId: bhandara._id, title: bhandara.title,
            subtitle: `${bhandara.venue} - ${bhandara.date}, ${bhandara.startTime} to ${bhandara.endTime}`,
            details: { venue: bhandara.venue, sector: bhandara.sector, date: bhandara.date, startTime: bhandara.startTime, endTime: bhandara.endTime, people, organiser: bhandara.organiserName, free: true },
            validFrom: new Date(istDateTime(bhandara.date, bhandara.startTime).getTime() - 3600000), validUntil: istDateTime(bhandara.date, bhandara.endTime),
            singleUse: true, nonce: passToken.newNonce(), dedupeKey: `PROGRAMME:${bhandara._id}:${who._id}`,
        };
    });
    await Pass.insertMany(reservations);
    await Programme.updateOne({ _id: bhandara._id }, { $set: { registered: reservations.reduce((n, r) => n + r.details.people, 0) } });

    console.log('\nSeed complete. All demo accounts use SEED_PASSWORD from .env.');
    console.table([
        { role: 'SUPER_ADMIN', phone: '9000000001', name: superAdmin.name },
        { role: 'AUTHORITY', phone: '9000000002', name: authority.name },
        { role: 'NGO_ADMIN', phone: '9000000003', name: `${ngoAdmin.name} (Shri Ram Seva Trust)` },
        { role: 'CORPORATE_ADMIN', phone: '9000000004', name: corporateAdmin.name },
        { role: 'VOLUNTEER', phone: '9000000005', name: volunteer.name },
        { role: 'USER', phone: '9000000006', name: pilgrim.name },
        { role: 'USER', phone: '9000000007', name: `${pilgrim2.name} (pending volunteer)` },
        { role: 'NGO_ADMIN', phone: '9000000008', name: `${ngoAdmin2.name} (Annadan Samiti)` },
        { role: 'USER', phone: '9000000009', name: `${applicant.name} (pending NGO)` },
        { role: 'EVENT_HOST', phone: '9000000010', name: `${eventHost.name} (Nashik Sanskriti Manch, public events)` },
        { role: 'ORG_HOST', phone: '9000000011', name: `${orgHost.name} (Godavari College, public + campus events)` },
        { role: 'USER', phone: '9000000012', name: `${hostApplicant.name} (host request waiting for the Super Admin)` },
        { role: 'USER', phone: '9000000013', name: `${hostRejected.name} (host request not approved; can apply again)` },
        { role: 'KITCHEN_MANAGER', phone: '9000000014', name: `${kitchenManager.name} (Annapurna Annakshetra: approved at the Simhastha, waiting at the wari)` },
        { role: 'USER', phone: '9000000015', name: `${kitchenApplicant.name} (kitchen service waiting for the Super Admin)` },
    ]);
    console.log(`Campus access code for "Crowd Safety Volunteer Training": ${campusCode}`);
    console.log(`Public-event bookings: ${tickets.length} (by ${pool.length} demo pilgrims, phones 9000030100-9000030129). Invited to both campus/corporate events: 9000000006 (Ramesh).`);
    console.log(`Corporate access code for "Simhastha Infrastructure & CSR Summit": ${CORPORATE_CODE}`);
    console.log(`Lodgings: ${lodgings.length}, kitchens: ${centers.length}, meal slots: ${slots.length}, public event: ${cleanup.title}, wari: ${wari.title}`);
    await mongoose.disconnect();
}

/** A one-page PDF standing in for a certificate or an ID card (demo only). */
function demoDocument(title, line) {
    const text = `BT /F1 18 Tf 72 720 Td (${title}) Tj 0 -28 Td /F1 12 Tf (${line}) Tj ET`;
    const objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let out = '%PDF-1.4\n';
    const offsets = objs.map((body, i) => {
        const at = out.length;
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
        return at;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
}

main().catch(async (err) => {
    console.error(err);
    await mongoose.disconnect();
    process.exit(1);
});
