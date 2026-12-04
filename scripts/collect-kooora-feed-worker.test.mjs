import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { retryPublication, hasActiveCoverage, continuationDeadline, runFeedCycles,
  requestContinuation, publishSnapshots, coverageMode, FEED_INTERVAL_MS, FEED_CYCLES,
  FEED_QUIET_INTERVAL_MS, FEED_JOB_MS, runBounded } from './collect-kooora-feed-worker.mjs';

const at = Date.parse('2026-11-30T20:00:00Z');
const body = status => ({ version: 1, generatedAt: new Date(at).toISOString(), matches: [{
  match_id: 'kooora_one', kickoff_time: new Date(at - 30 * 60000).toISOString(), payload: { status } }] });

test('publication retries transient commit-ref failures but stops after four attempts', async () => {
  let calls = 0; const waits = [];
  assert.equal(await retryPublication(async () => { if (++calls < 3) throw Error('commit_refs_rules'); return 'published'; },
    { sleep: async ms => waits.push(ms) }), 'published');
  assert.deepEqual(waits, [10000, 20000]);
  calls = 0;
  await assert.rejects(retryPublication(async () => { calls++; throw Error('unavailable'); }, { sleep: async () => {} }));
  assert.equal(calls, 4);
});

test('a failed cycle keeps the worker alive and later updates continue at one-minute boundaries', async () => {
  let clock = at, reads = 0, writes = 0; const waits = [];
  const result = await runFeedCycles({ now: () => clock, deadline: at + 3600000,
    sleep: async ms => { waits.push(ms); clock += ms; },
    collect: async () => { reads++; if (reads === 2) throw Error('temporary source failure'); },
    publish: async () => { writes++; return { generatedAt: new Date(clock).toISOString() }; },
    snapshot: async () => body(reads === 4 ? 'RESULT' : 'LIVE'), report: () => {},
  });
  assert.equal(reads, 4); assert.equal(writes, 3); assert.equal(result.continue, false);
  assert.deepEqual(waits, [60000, 60000, 60000]);
});

test('minute collection stays within the existing bounded runner duration', async () => {
  let clock = at, reads = 0;
  assert.equal(FEED_INTERVAL_MS, 60000);
  assert.equal((FEED_CYCLES - 1) * FEED_INTERVAL_MS, 25 * 60000);
  const result = await runFeedCycles({ now: () => clock, deadline: at + 3600000,
    sleep: async ms => { clock += ms; }, collect: async () => { reads++; },
    publish: async () => ({}), snapshot: async () => body('LIVE'), report: () => {} });
  assert.equal(reads, 26);
  assert.equal(clock - at, 25 * 60000);
  assert.equal(result.continue, true);
});

test('refresh continuation is bounded and does not keep empty or final schedules running', () => {
  assert.equal(continuationDeadline('', at), at + 8 * 3600000);
  assert.equal(continuationDeadline(new Date(at - 60000).toISOString(), at), at + 8 * 3600000);
  assert.throws(() => continuationDeadline(new Date(at + 9 * 3600000).toISOString(), at));
  assert.throws(() => continuationDeadline('not-a-date', at));
  assert.equal(hasActiveCoverage(body('LIVE'), at), true);
  assert.equal(hasActiveCoverage(body('RESULT'), at), false);
  assert.equal(hasActiveCoverage({ matches: [] }, at), false);
  assert.equal(hasActiveCoverage({ matches: [{ kickoff_time: new Date(at - 4 * 3600000).toISOString(), payload: { status: 'FIXTURE' } }] }, at), true);
  assert.equal(hasActiveCoverage({ matches: [{ kickoff_time: new Date(at - 9 * 3600000).toISOString(), payload: { status: 'FIXTURE' } }] }, at), false);
});

test('an active fresh feed renews the eight-hour handoff instead of stopping mid-match', async () => {
  let clock = at;
  const result = await runFeedCycles({ now: () => clock, deadline: at + 60000,
    sleep: async ms => { clock += ms; }, collect: async () => {}, publish: async () => ({}),
    snapshot: async () => body('LIVE'), report: () => {} });
  assert.equal(result.published, 1);
  assert.equal(result.continue, true);
  assert.equal(Date.parse(result.deadline), clock + 8 * 3600000);
});

test('a wholly failed job cannot renew a chain indefinitely', async () => {
  const result = await runFeedCycles({ now: () => at, cycles: 1, collect: async () => { throw Error('offline'); },
    publish: async () => ({}), snapshot: async () => body('LIVE'), report: () => {} });
  assert.equal(result.published, 0); assert.equal(result.continue, false);
});

test('a morning run keeps watching later fixtures instead of abandoning the day', async () => {
  const morning = Date.parse('2026-12-04T07:00:00Z');
  let clock = morning, reads = 0;
  const schedule = { matches: [{ kickoff_time: '2026-12-04T10:30:00Z', payload: { status: 'FIXTURE' } }] };
  assert.equal(hasActiveCoverage(schedule, morning), false);
  assert.equal(coverageMode(schedule, morning), 'waiting');
  const result = await runFeedCycles({ now: () => clock, deadline: morning + 8 * 3600000,
    sleep: async ms => { clock += ms; }, collect: async () => { reads++; }, publish: async () => ({}),
    snapshot: async () => schedule, report: () => {} });
  assert.equal(FEED_QUIET_INTERVAL_MS, 300000); assert.equal(FEED_JOB_MS, 1500000);
  assert.equal(reads, 6); assert.equal(clock - morning, FEED_JOB_MS);
  assert.equal(result.mode, 'waiting'); assert.equal(result.continue, true);
});

test('the next workflow is reserved after first publication, before a later cycle can hang or fail', async () => {
  let clock = at, count = 0; const calls = [];
  const result = await runFeedCycles({ now: () => clock, cycles: 2, sleep: async ms => { clock += ms; },
    collect: async ({ signal }) => { assert.ok(signal instanceof AbortSignal); calls.push(`collect${++count}`); if (count === 2) throw Error('late failure'); },
    publish: async () => { calls.push('publish'); return {}; }, snapshot: async () => body('LIVE'),
    onCoverage: async ({ deadline, signal }) => { assert.ok(signal instanceof AbortSignal); assert.ok(Date.parse(deadline) > clock); calls.push('reserve'); }, report: () => {} });
  assert.deepEqual(calls, ['collect1', 'publish', 'reserve', 'collect2']);
  assert.equal(result.continuationQueued, true); assert.equal(result.published, 1);
});

test('a hung operation is aborted within its hard budget rather than blocking the workflow handoff', async () => {
  let signal;
  const started = performance.now();
  await assert.rejects(runBounded(value => { signal = value; return new Promise(() => {}); }, 20), /deadline/);
  assert.equal(signal.aborted, true); assert.ok(performance.now() - started < 1000);
  let calls = 0;
  await assert.rejects(retryPublication(async () => { calls++; throw Error('offline'); }, { signal }), /deadline|abort/i);
  assert.equal(calls, 0);
});

test('a hanging later cycle leaves the pre-reserved successor intact', async () => {
  let clock = at, calls = 0, reserved = 0, blockedSignal;
  const result = await runFeedCycles({ now: () => clock, cycles: 2, cycleTimeoutMs: 20,
    sleep: async ms => { clock += ms; }, collect: async ({ signal }) => {
      if (++calls === 2) { blockedSignal = signal; await new Promise(() => {}); }
    }, publish: async () => ({}), snapshot: async () => body('LIVE'),
    onCoverage: async () => { reserved++; }, report: () => {} });
  assert.equal(reserved, 1); assert.equal(blockedSignal.aborted, true);
  assert.equal(result.continuationQueued, true); assert.equal(result.published, 1);
});

test('quiet watching changes to one-minute collection as the next fixture approaches', async () => {
  let clock = at;
  const times = [], schedule = { matches: [{ kickoff_time: new Date(at + 120 * 60000).toISOString(), payload: { status: 'FIXTURE' } }] };
  const result = await runFeedCycles({ now: () => clock, cycles: 9, maxJobMs: 40 * 60000,
    sleep: async ms => { clock += ms; }, collect: async () => { times.push(clock - at); }, publish: async () => ({}),
    snapshot: async () => schedule, report: () => {} });
  assert.deepEqual(times.map(ms => ms / 60000), [0, 5, 10, 15, 20, 25, 30, 31, 32]);
  assert.equal(result.mode, 'active'); assert.equal(result.continue, true);
  assert.equal(coverageMode({ matches: [] }, at), 'idle');
  assert.equal(coverageMode({ matches: [{ kickoff_time: new Date(at + 13 * 3600000).toISOString(), payload: { status: 'FIXTURE' } }] }, at), 'idle');
});

test('continuation uses only the existing repository workflow and carries a fixed deadline', async () => {
  let request;
  await requestContinuation({ deadline: new Date(at).toISOString(), token: 'test-only', fetchImpl: async (url, options) => {
    request = { url, ...options }; return new Response(null, { status: 204 });
  } });
  assert.equal(request.url, 'https://api.github.com/repos/Demphil/koratv-web/actions/workflows/collect-kooora-feed.yml/dispatches');
  assert.deepEqual(JSON.parse(request.body), { ref: 'main', inputs: { continue_until: new Date(at).toISOString() } });
  assert.equal(request.redirect, 'error');
});

test('publication writes only the two sanitized files and never force-pushes or overwrites a newer feed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kooora-publish-')), directory = join(root, 'branch'), generatedDirectory = join(root, 'generated');
  await mkdir(join(directory, 'site-metadata'), { recursive: true }); await mkdir(generatedDirectory);
  const older = { ...body('LIVE'), generatedAt: new Date(at - 60000).toISOString() };
  await writeFile(join(directory, 'site-metadata/matches.json'), JSON.stringify(older));
  await writeFile(join(generatedDirectory, 'matches.json'), JSON.stringify(body('RESULT')));
  await writeFile(join(generatedDirectory, 'catalog.json'), JSON.stringify(body('RESULT')));
  const commands = [], executeGit = async (_cmd, args) => { commands.push(args); };
  await publishSnapshots({ directory, generatedDirectory, executeGit });
  assert.equal(JSON.parse(await readFile(join(directory, 'site-metadata/matches.json'))).matches[0].payload.status, 'RESULT');
  assert.ok(commands.some(args => args.includes('HEAD:public-match-feed')));
  assert.equal(commands.some(args => args.some(value => /--force|--hard/.test(value))), false);
  const count = commands.length;
  assert.deepEqual(await publishSnapshots({ directory, generatedDirectory, executeGit }), { unchanged: true });
  assert.equal(commands.length - count, 2);
});
