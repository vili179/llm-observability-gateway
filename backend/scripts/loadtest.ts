import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { runLoad } from './lib/loadtest.ts';

// Runs one load test against a server that is already running with PROVIDER_MODE=mock.
// scripts/loadtest-suite.ts starts its own servers and runs every scenario.

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:8888' },
    label: { type: 'string', default: 'manual' },
    seconds: { type: 'string', default: '60' },
    concurrency: { type: 'string', default: '20' },
    out: { type: 'string' },
  },
});
const seconds = Number(values.seconds);
const concurrency = Number(values.concurrency);
if (!(seconds > 0) || !(concurrency >= 1) || !Number.isInteger(concurrency)) {
  throw new Error('--seconds must be a positive number and --concurrency a positive whole number');
}
const apiKey = process.env['API_KEY'];
if (!apiKey) throw new Error('API_KEY must be set to the key of the server under test');

const result = await runLoad({ url: values.url, apiKey, label: values.label, seconds, concurrency });
const json = `${JSON.stringify(result, null, 2)}\n`;
if (values.out) await writeFile(values.out, json);
console.log(json);
