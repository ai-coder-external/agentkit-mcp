#!/usr/bin/env node
// What the Swarm runs of the last days cost, what they would sell for and what margin that leaves:
// `node scripts/swarm-tariff.mjs --env staging [--days 7]`, or `--local` for the database of `wrangler dev`.
//
// For whoever runs the gateway only: it needs CLOUDFLARE_API_TOKEN to read the gateway's database. It only
// reads, and only amounts, states and run ids, never an owner or content. The price is simulated and
// nobody is charged by it. It lists the runs started in those days whose records are still stored.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const USAGE = 'Usage: node scripts/swarm-tariff.mjs (--env staging | --local [--persist-to <dir>]) [--days <n>]';

// The calculation is TypeScript of the swarm package, so it is bundled here instead of copied.
const { outputFiles } = await build({
  entryPoints: [resolve(root, 'packages/swarm/src/tariff-report.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'error',
});
const bundle = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
const { readTariffOptions, tariffQuery, tariffReport, tariffRows } = await import(bundle);

function refuse(reason) {
  console.error(`${reason}\n${USAGE}`);
  process.exit(1);
}

function commandLine() {
  try {
    return parseArgs({
      options: {
        env: { type: 'string' },
        local: { type: 'boolean' },
        'persist-to': { type: 'string' },
        days: { type: 'string', default: '7' },
      },
    }).values;
  } catch (error) {
    return refuse(error.message);
  }
}

const { env: target, local, days: daysText, 'persist-to': persistTo } = commandLine();
const options = readTariffOptions({ env: target, local, days: daysText, persistTo });
if ('error' in options) refuse(options.error);
const { days } = options;

const since = Date.now() - days * 86_400_000;
// A run without a limit is stored with a limit of 0. A run the runtime never reported has no snapshot.
const sql = tariffQuery(since);
const database = local
  ? ['DB', '--local', ...(persistTo ? ['--persist-to', resolve(persistTo)] : [])]
  : ['DB', '--env', 'staging', '--remote'];
const read = spawnSync('npx', ['wrangler', 'd1', 'execute', ...database, '--json', '--command', sql], {
  cwd: resolve(root, 'apps/worker'),
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (read.status !== 0) {
  console.error('The database could not be read. Check CLOUDFLARE_API_TOKEN, or run with --local.');
  process.exit(1);
}
// Never echo CLI output. It can contain account details or fragments of a failed response.
function decode(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
const results = tariffRows(decode(read.stdout));
if (!results) refuse('No readable database result. No totals were calculated.');
const rows = results.map(({ reasonCode, retryable, reportedState, spend, usage, ledger, ...row }) => ({
  ...row,
  ledger: decode(ledger),
  reason: reasonCode === null ? null : { code: reasonCode, retryable: Boolean(retryable) },
  snapshot:
    spend === null && reportedState === null
      ? null
      : { state: reportedState, spend: decode(spend), usage: decode(usage) },
}));
console.log(tariffReport(rows, days));
