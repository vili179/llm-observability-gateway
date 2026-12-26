import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import type { CommandStartedEvent } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoRequestStore } from '../../src/store/mongoRequestStore.ts';
import { InMemoryRequestStore } from '../../src/store/requestStore.ts';
import { record } from '../helpers.ts';
import { describeStoreContract } from './storeContract.ts';

const TEST_DB_PREFIX = 'llm_obs_contract_';

describeStoreContract('in-memory', async () => new InMemoryRequestStore());

const mongoUri = process.env['MONGODB_URI'];

describe.skipIf(!mongoUri)('MongoDB (needs MONGODB_URI)', () => {
  // Never the configured database: this suite deletes everything it finds.
  const dbName = `${TEST_DB_PREFIX}${randomUUID().replaceAll('-', '')}`;
  let client: MongoClient;
  let store: MongoRequestStore;

  beforeAll(async () => {
    client = new MongoClient(mongoUri ?? '', { serverSelectionTimeoutMS: 5_000, monitorCommands: true });
    store = new MongoRequestStore(client.db(dbName));
    await store.ensureIndexes();
  });

  afterAll(async () => {
    const db = client.db(dbName);
    if (!db.databaseName.startsWith(TEST_DB_PREFIX)) throw new Error(`refusing to drop ${db.databaseName}`);
    await db.dropDatabase();
    await client.close();
  });

  describeStoreContract('MongoDB', async () => {
    await store.deleteAll();
    return store;
  });

  it.each([undefined, 'api'] as const)('uses an index for every stats query (source: %s)', async (source) => {
    await store.save(record());
    const commands: CommandStartedEvent['command'][] = [];
    const capture = (event: CommandStartedEvent) => {
      if (event.commandName === 'aggregate') commands.push(event.command);
    };
    client.on('commandStarted', capture);
    await store.stats({ since: new Date(0), bucketMinutes: 5, source });
    client.off('commandStarted', capture);

    // Explains the queries the store really sent, so this cannot drift from the implementation.
    expect(commands).toHaveLength(3);
    for (const { aggregate, pipeline } of commands) {
      const plan = JSON.stringify(
        await client.db(dbName).command({ explain: { aggregate, pipeline, cursor: {} }, verbosity: 'queryPlanner' }),
      );
      expect(plan).toContain('"IXSCAN"');
      expect(plan).not.toContain('"COLLSCAN"');
    }
  });
});
