import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppCacheClient } from './player-app-cache.mjs';
test('shared app cache reads cannot trigger provider endpoints or expose the application API key', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'player-app-cache-')); let calls = 0, time = Date.now();
  const options = { origin: 'https://api.korascoreai.com', publicKey: 'public-client-test', cacheDir, now: () => time,
    fetchImpl: async (url, init) => {
      calls++; assert.equal(url, 'https://api.korascoreai.com/functions/v1/sports');
      assert.deepEqual(JSON.parse(init.body), { resource: 'liveFixtures', params: {} });
      assert.equal(init.headers['x-apisports-key'], undefined);
      return new Response(JSON.stringify([{ fixture: { id: 123, date: '2026-11-27T20:00:00Z' }, teams: { home: { id: 1 }, away: { id: 2 } } }]));
    } };
  try {
    const client = createAppCacheClient(options);
    assert.equal((await client.request('/fixtures', { date: '2026-11-27' })).length, 1);
    await client.request('/fixtures', { id: 123 }); assert.equal(calls, 1);
    const restarted = createAppCacheClient(options); await restarted.request('/fixtures', { id: 123 }); assert.equal(calls, 1);
    assert.equal(restarted.quota().providerRequests, 0);
    await assert.rejects(client.request('/fixtures/statistics', { fixture: 123 }), /denied/);
    await assert.rejects(client.request('/fixtures', { live: 'all' }), /denied/);
    for (const name of await readdir(cacheDir)) assert.ok(!(await readFile(join(cacheDir, name), 'utf8')).includes(options.publicKey));
  } finally { await rm(cacheDir, { recursive: true, force: true }); }
});

test('a valid shared summary larger than two MiB is accepted and reused for every fixture', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'player-app-large-'));
  let calls = 0;
  const row = { fixture: { id: 123, date: '2026-11-29T14:30:00Z' }, teams: { home: { id: 1 }, away: { id: 2 } },
    cachedDetail: 'x'.repeat(2 * 1024 * 1024 + 100) };
  const options = { origin: 'https://api.korascoreai.com', publicKey: 'test-public-key', cacheDir,
    fetchImpl: async () => { calls++; return new Response(JSON.stringify([row])); } };
  try {
    const client = createAppCacheClient(options);
    assert.equal((await client.request('/fixtures', { date: '2026-11-29' })).length, 1);
    assert.equal((await client.request('/fixtures', { id: 123 })).length, 1);
    const restarted = createAppCacheClient(options);
    assert.equal((await restarted.request('/fixtures', { id: 123 })).length, 1);
    assert.equal(calls, 1);
  } finally { await rm(cacheDir, { recursive: true, force: true }); }
});

test('an oversized or unavailable shared summary is requested once per cooldown, not once per match', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'player-app-backoff-'));
  let calls = 0, at = Date.now();
  const client = createAppCacheClient({ origin: 'https://api.korascoreai.com', publicKey: 'test-public-key', cacheDir,
    now: () => at, fetchImpl: async () => { calls++; return new Response('x'.repeat(8 * 1024 * 1024 + 1)); } });
  try {
    for (let id = 1; id <= 28; id++) await assert.rejects(client.request('/fixtures', { id }), /size limit/);
    assert.equal(calls, 1);
    at += 15 * 60000 + 1;
    await assert.rejects(client.request('/fixtures', { id: 29 }), /size limit/);
    assert.equal(calls, 2);
  } finally { await rm(cacheDir, { recursive: true, force: true }); }
});

test('the shared dated catalog includes upcoming games omitted by liveFixtures and reuses the persisted budget', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'player-app-catalog-'));
  const now = Date.parse('2026-11-29T16:00:00Z'), calls = [];
  const future = { fixture: { id: 555, date: '2026-11-29T20:00:00Z', status: { short: 'NS' } },
    league: { id: 140, name: 'La Liga' }, teams: { home: { id: 1, name: 'Home' }, away: { id: 2, name: 'Away' } }, goals: { home: null, away: null } };
  const options = { origin: 'https://api.korascoreai.com', publicKey: 'test-public-key', cacheDir, withDetails: true,
    detailDailyLimit: 1, now: () => now, fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); calls.push(body);
      if (body.resource === 'liveFixtures') return Response.json([]);
      assert.equal(body.resource, 'fixtures'); assert.equal(body.params.timezone, 'Africa/Casablanca');
      return Response.json([future]);
    } };
  try {
    const first = createAppCacheClient(options);
    assert.equal((await first.request('/fixtures', { date: '2026-11-29' }))[0].fixture.id, 555);
    assert.equal((await first.request('/fixtures', { id: 555 }))[0].fixture.id, 555);
    assert.equal(first.quota().detailBudgetRemaining, 0);
    const restarted = createAppCacheClient(options);
    assert.equal((await restarted.cachedFixtures('2026-11-29')).fixtures[0].fixture.id, 555);
    assert.equal((await restarted.request('/fixtures', { date: '2026-11-30' })).length, 0);
    assert.equal(calls.filter(c => c.resource === 'fixtures').length, 1);
    assert.equal(calls.length, 2);
  } finally { await rm(cacheDir, { recursive: true, force: true }); }
});
