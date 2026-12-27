import { readFile, writeFile } from 'node:fs/promises';
import { parsePrompts } from './lib/benchmarkRun.ts';
import { listPricesCsv, promptsCsv } from './lib/warehouseSeeds.ts';

// The dbt seeds are copies of files that the backend owns. A test fails when they drift apart.

const seeds = '../analytics/seeds';
await writeFile(`${seeds}/prompts.csv`, promptsCsv(parsePrompts(await readFile('benchmark/prompts.json', 'utf8'))));
await writeFile(`${seeds}/list_prices.csv`, listPricesCsv(await readFile('config/prices.json', 'utf8')));
