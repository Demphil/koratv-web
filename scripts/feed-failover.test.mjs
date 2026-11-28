import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWebsiteMatchFeed } from '../shared/public-match-feed.mjs';
import { loadPublicSiteMatches } from '../shared/site-build-feed.mjs';

const now = Date.parse('2026-11-28T20:00:00Z');
const fixture = { id: 'kooora_live', source: 'kooora', home_team: 'Home', away_team: 'Away',
  kickoff_time: '2026-11-28T19:00:00Z', payload: { status: 'LIVE', score: '2 - 0' } };
const snapshot = { version: 1, generatedAt: new Date(now).toISOString(), matches: [fixture] };

test('a slow GitHub request cannot hold a healthy metadata feed behind sequential timeouts', async () => {
  let slowCancelled = false, metadataRequests = 0;
  const started = performance.now();
  const rows = await loadWebsiteMatchFeed('https://stream-api.koratv.click', {
    now, metadataOrigin: 'https://aws-stream.koratv.click', metadataFallbackDelayMs: 25,
    fetchImpl: async (url, options) => {
      const value = String(url);
      if (value.includes('view=selection')) return Response.json({ version: 1, revision: 1, enabled: false, matches: [] });
      if (value.includes('/git/ref/')) return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response('', { status: 503 })), 350);
        options.signal.addEventListener('abort', () => { clearTimeout(timer); slowCancelled = true; reject(options.signal.reason); }, { once: true });
      });
      if (value === 'https://aws-stream.koratv.click/site-metadata/matches.json') {
        metadataRequests++; return Response.json(snapshot);
      }
      return new Response('', { status: 503 });
    },
  });
  assert.equal(rows[0].score, '2 - 0');
  assert.ok(performance.now() - started < 250, 'healthy cards must not wait for a blocked GitHub request');
  assert.equal(metadataRequests, 1);
  assert.equal(slowCancelled, true);
});

test('a delayed feed does not break publication when the public metadata backup is fresh', async () => {
  const previous = process.env.SITE_MATCHES_SNAPSHOT_URL;
  process.env.SITE_MATCHES_SNAPSHOT_URL = 'https://raw.githubusercontent.com/Demphil/koratv-web/public-match-feed/site-metadata/matches.json';
  const calls = [];
  try {
    const rows = await loadPublicSiteMatches({ siteUrl: 'https://fraja.online', now, fetchImpl: async url => {
      calls.push(String(url));
      return Response.json(String(url).startsWith('https://aws-stream.koratv.click/') ? snapshot
        : { ...snapshot, generatedAt: new Date(now - 7 * 3600000).toISOString() });
    } });
    assert.equal(rows[0].id, 'kooora_live');
    assert.deepEqual(calls, [process.env.SITE_MATCHES_SNAPSHOT_URL, 'https://aws-stream.koratv.click/site-metadata/matches.json']);
  } finally {
    if (previous === undefined) delete process.env.SITE_MATCHES_SNAPSHOT_URL;
    else process.env.SITE_MATCHES_SNAPSHOT_URL = previous;
  }
});

test('publication rejects both sources when neither contains a valid current snapshot', async () => {
  const calls = [];
  await assert.rejects(loadPublicSiteMatches({ siteUrl: 'https://fraja.online', now, fetchImpl: async url => {
    calls.push(String(url));
    return Response.json({ ...snapshot, generatedAt: new Date(now - 7 * 3600000).toISOString() });
  } }), /stale/);
  assert.equal(new Set(calls).size, 2);
});
