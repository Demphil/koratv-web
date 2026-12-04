import test from 'node:test';
import assert from 'node:assert/strict';
import { matchDisplayState, preferMatchUpdate, frontendMatchState } from '../shared/match-lifecycle.mjs';
import { normalizeWebsiteMatch, loadWebsiteMatchFeed } from '../shared/public-match-feed.mjs';

const now = Date.parse('2026-11-29T20:00:00Z');
const row = (status, observed = now) => ({ matchId: 'match-1', status,
  scheduledAt: new Date(now - 60 * 60000).toISOString(), sourceCheckedAt: new Date(observed).toISOString() });

test('the preparation window opens playback without inventing a live match status', () => {
  const match = { ...row('NS'), scheduledAt: new Date(now + 15 * 60000).toISOString() };
  assert.equal(frontendMatchState(match, 15), 'live');
  assert.equal(matchDisplayState(match, now), 'upcoming');
  assert.equal(matchDisplayState({ ...match, scheduledAt: new Date(now - 60000).toISOString() }, now), 'pending');
});

test('stale live observations do not remain live indefinitely and do not fabricate final results', () => {
  assert.equal(matchDisplayState(row('LIVE'), now), 'live');
  assert.equal(matchDisplayState(row('LIVE', now - 11 * 60000), now), 'pending');
  assert.equal(matchDisplayState(row('FT', now - 11 * 60000), now), 'ended');
});

test('new source finals override richer stale live cards and cannot regress on a late older response', () => {
  const live = { ...row('LIVE', now - 60000), sourceReady: true, resourceStatus: 'ASSIGNED', liveMinute: 90 };
  const final = row('RESULT');
  assert.equal(preferMatchUpdate(live, final), final);
  assert.equal(preferMatchUpdate(final, live), final);
  assert.equal(preferMatchUpdate(row('RESULT'), row('LIVE')).status, 'RESULT');
  assert.equal(preferMatchUpdate(row('RESULT'), row('LIVE', now + 600000)).status, 'RESULT');
});

test('forced refresh bypasses an outdated mutable CDN copy and reads the latest GitHub commit', async () => {
  const snapshot = (status, observed) => ({ version: 1, generatedAt: new Date(observed).toISOString(), matches: [{
    source: 'kooora', id: 'match-1', home_team: 'Home', away_team: 'Away', kickoff_time: new Date(now - 3600000).toISOString(),
    payload: { status, sourceCheckedAt: new Date(observed).toISOString() } }] });
  const requests = [];
  const matches = await loadWebsiteMatchFeed('https://stream-api.koratv.click', { now, force: true,
    metadataOrigin: 'https://aws-stream.koratv.click', fetchImpl: async url => {
      requests.push(String(url));
      if (url.includes('view=selection')) return Response.json({ version: 1, revision: 1, enabled: false, matches: [] });
      if (url.includes('/git/ref/')) return Response.json({ ref: 'refs/heads/public-match-feed', object: { type: 'commit', sha: 'b'.repeat(40) } });
      return Response.json(snapshot(url.includes('b'.repeat(40)) ? 'RESULT' : 'LIVE', url.includes('b'.repeat(40)) ? now : now - 8 * 60000));
    } });
  assert.equal(matches[0].status, 'RESULT');
  assert.ok(requests.some(url => url.includes('b'.repeat(40))));
});

test('raw source status replaces contradictory cached summary flags', () => {
  const match = normalizeWebsiteMatch({ ...row('LIVE'), home_team: 'Home', away_team: 'Away', isLive: true,
    playbackState: 'live', payload: { status: 'RESULT', isLive: false, isFinished: true } });
  assert.equal(match.status, 'RESULT'); assert.equal(match.isLive, false);
  assert.equal(match.isFinished, true); assert.equal(match.playbackState, 'ended');
});

test('a newer mirror final beats a faster but older valid GitHub snapshot', async () => {
  const body = (status, at) => ({ version: 1, generatedAt: new Date(at).toISOString(), matches: [{
    source: 'kooora', id: 'match-1', home_team: 'Home', away_team: 'Away',
    kickoff_time: new Date(now - 3600000).toISOString(), payload: { status } }] });
  const matches = await loadWebsiteMatchFeed('https://stream-api.koratv.click', { now, force: true, metadataFallbackDelayMs: 0,
    metadataOrigin: 'https://aws-stream.koratv.click', fetchImpl: async url => {
      if (url.includes('view=selection')) return new Response('', { status: 503 });
      if (url.startsWith('https://raw.githubusercontent.com/')) return Response.json(body('LIVE', now - 5 * 60000));
      await new Promise(resolve => setTimeout(resolve, 30));
      return Response.json(body('RESULT', now));
    } });
  assert.equal(matches[0].status, 'RESULT');
});

test('a three-minute CDN copy cannot hide a fresh final from a moderately slower mirror', async () => {
  const snapshot = (status, observed) => ({ version: 1, generatedAt: new Date(observed).toISOString(), matches: [{
    source: 'kooora', id: 'match-1', home_team: 'Home', away_team: 'Away', kickoff_time: new Date(now - 3600000).toISOString(), payload: { status } }] });
  const matches = await loadWebsiteMatchFeed('https://stream-api.koratv.click', { now, force: true,
    metadataFallbackDelayMs: 0, metadataOrigin: 'https://aws-stream.koratv.click', fetchImpl: async url => {
      if (url.includes('view=selection')) return Response.json({ version: 1, revision: 1, enabled: false, matches: [] });
      if (url.includes('/git/ref/')) return new Response(null, { status: 429 });
      if (url.startsWith('https://raw.githubusercontent.com/')) return Response.json(snapshot('LIVE', now - 3 * 60000));
      await new Promise(resolve => setTimeout(resolve, 300)); return Response.json(snapshot('RESULT', now));
    } });
  assert.equal(matches[0].status, 'RESULT');
});

test('thirty-second forced polling reuses the bounded one-minute ref cache', async () => {
  let refCalls = 0;
  const fetchImpl = async url => {
    if (url.includes('view=selection')) return Response.json({ version: 1, revision: 1, enabled: false, matches: [] });
    if (url.includes('/git/ref/')) { refCalls++; return Response.json({ ref: 'refs/heads/public-match-feed', object: { type: 'commit', sha: 'c'.repeat(40) } }); }
    const fresh = url.includes('c'.repeat(40));
    return Response.json({ version: 1, generatedAt: new Date(fresh ? now : now - 3 * 60000).toISOString(), matches: [{
      source: 'kooora', id: 'match-1', home_team: 'Home', away_team: 'Away', kickoff_time: new Date(now - 3600000).toISOString(), payload: { status: fresh ? 'RESULT' : 'LIVE' } }] });
  };
  for (const clock of [now, now + 30000, now + 60001]) {
    const rows = await loadWebsiteMatchFeed('https://stream-api.koratv.click', { now: clock, force: true, fetchImpl });
    assert.equal(rows[0].status, 'RESULT');
  }
  assert.equal(refCalls, 2);
});
