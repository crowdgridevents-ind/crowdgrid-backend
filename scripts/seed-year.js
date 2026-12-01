/**
 * Adds the 2027 calendar of public events (scripts/year-events.js) to an EXISTING database and
 * applies the capacity rule (concerts 600-700, everything else 60-70). Nothing is deleted:
 *   - events already there (same slug) are left as they are, so running it twice is harmless;
 *   - capacity never drops below the tickets already sold for an event.
 *
 *   npm run seed:year            uses MONGO_URI from .env
 *   npm run seed:year -- --dry   shows what would change, writes nothing
 */
require('dotenv').config();
require('../utils/dns'); // optional DNS_SERVERS override for Atlas
const mongoose = require('mongoose');
const Event = require('../modules/event/event.model');
const { yearEvents, addYearEvents, normaliseCapacities, capacityFor, findOrganiser } = require('./year-events');

async function main() {
    const dry = process.argv.includes('--dry');
    if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
    await require('../utils/dns').connectMongo(mongoose, process.env.MONGO_URI);
    console.log(`Connected to ${mongoose.connection.name}${dry ? ' (dry run: nothing is written)' : ''}`);

    if (dry) {
        const slugs = yearEvents().map((e) => e.slug);
        const there = new Set((await Event.find({ slug: { $in: slugs } }, 'slug').lean()).map((e) => e.slug));
        console.log(`Would add ${slugs.length - there.size} events (${there.size} already there)`);
        for (const e of await Event.find({ kind: 'PUBLIC' }, 'title category slug capacity attendeesCount').lean()) {
            const to = Math.max(capacityFor(e.category, e.slug), e.attendeesCount || 0);
            if (to !== e.capacity) console.log(`  capacity ${e.title}: ${e.capacity} -> ${to}`);
        }
    } else {
        const organiser = await findOrganiser(Event);
        if (!organiser) throw new Error('No public event or super admin found to list the new events under');
        const { added, alreadyThere } = await addYearEvents(Event, organiser);
        console.log(`Added ${added} events for 2027 (${alreadyThere} were already there)`);
        const { changed, keptForBookings } = await normaliseCapacities(Event);
        console.log(`Capacity updated on ${changed.length} events`);
        for (const line of changed) console.log(`  ${line}`);
        if (keptForBookings.length) {
            console.log('Kept above the rule because tickets are already sold:');
            for (const line of keptForBookings) console.log(`  ${line}`);
        }
    }
    await mongoose.disconnect();
}

main().catch(async (err) => {
    console.error(err.message);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
});
