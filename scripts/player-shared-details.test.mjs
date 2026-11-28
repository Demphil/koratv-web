import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSharedDetails } from './player-shared-details.mjs';

const fixture = (now, id = 123) => ({ fixture: { id, date: new Date(now - 30 * 60000).toISOString(), status: { short: '1H' } },
  teams: { home: { id: 1 }, away: { id: 2 } } });
const payload = resource => resource === 'lineups'
  ? [{ team: { id: 1 }, startXI: [{ player: { name: 'Player' } }], substitutes: [] }]
  : resource === 'stats' ? [{ team: { id: 1 }, statistics: [{ type: 'Ball Possession', value: '55%' }] }]
    : [{ team: { id: 1 }, type: 'Goal', player: { name: 'Player' } }];
async function sandbox(run) {
  const dir = await mkdtemp(join(tmpdir(), 'shared-details-test-'));
  try { await run(dir); }
  finally { assert.ok(dir.startsWith(join(tmpdir(), 'shared-details-test-'))); await rm(dir, { recursive: true, force: true }); }
}
const config = (cacheDir, now, fetchImpl, extra = {}) => ({ origin: 'https://api.korascoreai.com', publicKey: 'public-client-test', cacheDir, now: () => now.value, fetchImpl, ...extra });

test('lineups, statistics and events use exact shared sports resources and survive a worker restart', async () => sandbox(async dir => {
  const now = { value: Date.parse('2026-11-28T20:40:00Z') }, calls = [];
  const fetchImpl = async (url, options) => {
    assert.equal(url, 'https://api.korascoreai.com/functions/v1/sports');
    assert.equal(options.headers['x-apisports-key'], undefined);
    const body = JSON.parse(options.body); calls.push(body);
    return Response.json(payload(body.resource));
  };
  const client = createSharedDetails(config(dir, now, fetchImpl));
  const first = await client.enrich(fixture(now.value));
  assert.equal(first.lineups[0].startXI[0].player.name, 'Player'); assert.equal(first.statistics[0].statistics[0].value, '55%');
  assert.equal(first.events[0].type, 'Goal'); assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(c => c.resource), ['lineups', 'stats', 'events']);
  assert.ok(calls.every(c => c.params.fixture === 123));
  const restarted = createSharedDetails(config(dir, now, fetchImpl));
  assert.equal((await restarted.enrich(fixture(now.value))).lineups.length, 1); assert.equal(calls.length, 3);
  assert.ok(!(await readFile(join(dir, 'app-shared-details.json'), 'utf8')).includes('public-client-test'));
}));

test('daily cap persists before HTTP and cannot be reset by restarting or increasing configuration', async () => sandbox(async dir => {
  const now = { value: Date.parse('2026-11-28T20:40:00Z') }; let calls = 0;
  const fetchImpl = async (_url, options) => { calls++; return Response.json(payload(JSON.parse(options.body).resource)); };
  const client = createSharedDetails(config(dir, now, fetchImpl, { dailyLimit: 999 }));
  for (let id = 1; id <= 10; id++) await client.enrich(fixture(now.value, id));
  assert.equal(calls, 24);
  const restarted = createSharedDetails(config(dir, now, fetchImpl));
  await restarted.enrich(fixture(now.value, 11)); assert.equal(calls, 24);
  assert.equal(restarted.metrics().detailBudgetRemaining, 0);
  now.value += 86400000;
  await createSharedDetails(config(dir, now, fetchImpl)).enrich(fixture(now.value, 12)); assert.equal(calls, 27);
}));

test('shared quota denial backs off the complete enrichment without erasing available match context', async () => sandbox(async dir => {
  const now = { value: Date.parse('2026-11-28T20:40:00Z') }; let calls = 0;
  const fetchImpl = async () => { calls++; return new Response('', { status: 429 }); };
  const row = fixture(now.value);
  const first = await createSharedDetails(config(dir, now, fetchImpl)).enrich(row);
  assert.equal(calls, 1); assert.equal(first.fixture.id, row.fixture.id);
  now.value += 60000;
  await createSharedDetails(config(dir, now, fetchImpl)).enrich(row); assert.equal(calls, 1);
}));

test('wrong team identities, finished games and invalid limits cannot trigger unsafe detail publication', async () => sandbox(async dir => {
  const now = { value: Date.parse('2026-11-28T20:40:00Z') }; let calls = 0;
  const fetchImpl = async () => { calls++; return Response.json([{ team: { id: 999 }, startXI: [], substitutes: [] }]); };
  const client = createSharedDetails(config(dir, now, fetchImpl, { dailyLimit: 1 }));
  const result = await client.enrich(fixture(now.value)); assert.equal(result.lineups, undefined); assert.equal(calls, 1);
  const ended = fixture(now.value, 456); ended.fixture.status.short = 'FT';
  await client.enrich(ended); assert.equal(calls, 1);
  await createSharedDetails(config(dir, now, fetchImpl, { dailyLimit: NaN })).enrich(fixture(now.value, 789)); assert.equal(calls, 1);
}));

test('a corrupt persisted budget fails closed on every request without resetting the counter', async () => sandbox(async dir => {
  const now = { value: Date.parse('2026-11-28T20:40:00Z') }; let calls = 0;
  const filename = join(dir, 'app-shared-details.json');
  const corrupt = JSON.stringify({ version: 1, day: '2026-11-28', attempts: -1, records: {} });
  await writeFile(filename, corrupt);
  const client = createSharedDetails(config(dir, now, async () => { calls++; return Response.json([]); }));
  await assert.rejects(client.enrich(fixture(now.value)), /Invalid shared detail cache/);
  await assert.rejects(client.enrich(fixture(now.value, 456)), /Invalid shared detail cache/);
  assert.equal(calls, 0); assert.equal(await readFile(filename, 'utf8'), corrupt);
}));

test('empty or failed refreshes retain the last valid details', async () => sandbox(async dir => {
  const now = { value: Date.parse('2026-11-28T20:40:00Z') }; let available = true;
  const fetchImpl = async (_url, options) => available ? Response.json(payload(JSON.parse(options.body).resource)) : Response.json([]);
  const row = fixture(now.value), first = await createSharedDetails(config(dir, now, fetchImpl)).enrich(row);
  now.value += 16 * 60000; available = false;
  const retained = await createSharedDetails(config(dir, now, fetchImpl)).enrich(row);
  assert.deepEqual(retained.lineups, first.lineups); assert.deepEqual(retained.statistics, first.statistics);
  assert.deepEqual(retained.events, first.events);
}));
