import { loadConfig } from '../src/config.ts';
import { connectMongoStore } from '../src/store/connect.ts';
import { demoRecords } from './lib/demoRecords.ts';

// Fills an empty dashboard with synthetic requests from the last 24 hours.

const COUNT = 300;
const DAY_MS = 24 * 60 * 60 * 1_000;

const { mongo, providers } = loadConfig(process.env);
if (!mongo) throw new Error('MONGODB_URI is required');
// Synthetic records must never end up in a database that also collects real provider calls.
if (providers.mode !== 'mock') throw new Error('refusing to seed: PROVIDER_MODE is not mock');

const { store, close } = await connectMongoStore(mongo);
try {
  // Any record at all: the statistics cover every source, so seeding would distort existing data.
  const { items } = await store.list({ limit: 1 });
  if (items.length > 0) {
    console.log('the database is not empty, nothing was seeded');
  } else {
    // One at a time, because lists follow the order of insertion.
    for (const record of demoRecords({ count: COUNT, now: new Date(), spanMs: DAY_MS, seed: 42 })) {
      await store.save(record);
    }
    console.log(`seeded ${COUNT} synthetic requests`);
  }
} finally {
  await close();
}
