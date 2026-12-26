import { MongoClient } from 'mongodb';
import type { Config } from '../config.ts';
import { MongoRequestStore } from './mongoRequestStore.ts';
import type { RequestStore } from './requestStore.ts';

export interface StoreConnection {
  store: RequestStore;
  close: () => Promise<void>;
}

/**
 * Creates the only MongoClient in the process. It owns the connection pool, so everything shares it.
 * Rejects when the database is unreachable. Falling back to memory would hide lost data.
 */
export async function connectMongoStore(mongo: NonNullable<Config['mongo']>): Promise<StoreConnection> {
  const client = new MongoClient(mongo.uri, { serverSelectionTimeoutMS: 5_000 });
  const store = new MongoRequestStore(client.db(mongo.dbName));
  await store.ensureIndexes();
  return { store, close: () => client.close() };
}
