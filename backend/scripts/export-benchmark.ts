import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { connectMongoStore } from '../src/store/connect.ts';
import { listAll } from '../src/store/requestStore.ts';
import { toWarehouseRow } from '../src/store/warehouseRow.ts';

// Writes every benchmark record as newline-delimited JSON, the format that `bq load` reads.

const OUTPUT = '../analytics/data/benchmark_requests.ndjson';

const { mongo } = loadConfig(process.env);
if (!mongo) throw new Error('MONGODB_URI is required');

const { store, close } = await connectMongoStore(mongo);
try {
  const rows = (await listAll(store, 'benchmark')).map(toWarehouseRow);
  // An empty file would replace a loaded table with nothing.
  if (rows.length === 0) throw new Error('there are no benchmark records to export');

  // Ordered by content, not by database id, so the same records always give the same file.
  rows.sort((a, b) => compare(a.created_at, b.created_at) || compare(a.request_id, b.request_id));
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));

  const runs = [...new Set(rows.map(({ run_id }) => run_id))].join(', ');
  console.log(`wrote ${rows.length} requests to ${OUTPUT} (runs: ${runs})`);
} finally {
  await close();
}

function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
