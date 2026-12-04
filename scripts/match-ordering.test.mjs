import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareMatchPriority, matchDisplayState } from '../shared/match-lifecycle.mjs';

const source = readFileSync(new URL('../assets/js/matches.js', import.meta.url), 'utf8');
const compare = (a, b, now) => compareMatchPriority(a, b, now.getTime());
const now = new Date('2026-11-17T20:00:00Z');
const fixture = (id, minutes, fields = {}) => ({ id, scheduledAt: new Date(now.getTime() + minutes * 60000).toISOString(),
  status: 'FIXTURE', playbackState: 'upcoming', ...fields });

test('live cards precede soon cards regardless of resource availability, then later and ended cards', () => {
  const rows = [
    fixture('ended', -90, { status: 'FT' }),
    fixture('later-waiting', 100, { resourceStatus: 'WAITING', sourceReady: false }),
    fixture('soon-45', 45),
    fixture('paused-live', -20, { status: 'HT', resourceStatus: 'PAUSED' }),
    fixture('live-waiting', -5, { status: '1H', resourceStatus: 'WAITING', sourceReady: false }),
    fixture('soon-15', 15, { playbackState: 'live' }),
    fixture('live-unassigned', -10, { status: '1H', sourceReady: false }),
    fixture('postponed', -120, { status: 'PST' }),
  ];
  assert.deepEqual(rows.sort((a, b) => compare(a, b, now)).map(row => row.id),
    ['paused-live', 'live-unassigned', 'live-waiting', 'soon-15', 'soon-45', 'later-waiting', 'postponed', 'ended']);
});

test('an open pre-match player is still upcoming in display order until actual kickoff', () => {
  const rows = [fixture('preparation', 10, { status: '', playbackState: 'live', resourceStatus: 'ASSIGNED' }),
    fixture('actual-live', -20, { status: 'LIVE', resourceStatus: 'WAITING' })];
  assert.deepEqual(rows.sort((a, b) => compare(a, b, now)).map(row => row.id), ['actual-live', 'preparation']);
});

test('explicit provider live status takes priority even if its schedule clock is slightly ahead', () => {
  const live = fixture('live', 1, { status: 'LIVE', sourceReady: false });
  assert.ok(compare(live, fixture('soon', 5), now) < 0);
  assert.equal(compare(live, live, now), 0);
});

test('unconfirmed old states never displace fresh live or upcoming fixtures and never become final by time', () => {
  const live = fixture('stale-live', -80, { status: '2H', sourceCheckedAt: new Date(now.getTime() - 11 * 60000).toISOString(),
    snapshotStale: true, awaitingSourceConfirmation: true });
  assert.equal(matchDisplayState(live, now.getTime()), 'pending');
  const rows = [fixture('later', 180), fixture('soon', 5), fixture('started', -2), live];
  assert.deepEqual(rows.sort((a, b) => compare(a, b, now)).map(row => row.id), ['soon', 'later', 'started', 'stale-live']);
  assert.equal(live.status, '2H');
  assert.ok(compare(fixture('fresh-live', -20, { status: 'LIVE', sourceCheckedAt: now.toISOString() }), live, now) < 0);
});

test('clock boundaries do not guess a final status, and a source final moves a running card last', () => {
  const upcoming = fixture('transition', 61);
  const live = fixture('live', -20, { status: '1H' });
  const atKickoff = new Date(now.getTime() + 61 * 60000);
  assert.equal(matchDisplayState(upcoming, atKickoff.getTime()), 'pending');
  assert.deepEqual([fixture('future', 180), upcoming, live].sort((a, b) => compare(a, b, atKickoff)).map(row => row.id),
    ['live', 'future', 'transition']);
  assert.deepEqual([{ ...live, status: 'FT' }, upcoming, fixture('future', 180)]
    .sort((a, b) => compare(a, b, atKickoff)).map(row => row.id), ['future', 'transition', 'live']);
  assert.equal(matchDisplayState(live, now.getTime() + 6 * 3600000), 'live');
});

test('publication rows and browser cards share ordering and timezone handling', () => {
  const rows = [fixture('soon', 30), fixture('ended', -120, { status: 'RESULT' }), fixture('live', -5, { status: 'P' }),
    fixture('later', 90), fixture('pending', -1)];
  const raw = rows.map(({ id, scheduledAt, status }) => ({ id, match_id: id, kickoff_time: scheduledAt, payload: { status } }));
  const sort = list => [...list].sort((a, b) => compare(a, b, now)).map(row => row.id);
  assert.deepEqual(sort(raw), sort(rows));
  assert.equal(compare(rows[0], { ...rows[0], scheduledAt: '2026-11-17T21:30:00+01:00' }, now), 0);
});

test('ties are deterministic and invalid dates do not become imminent games', () => {
  const a = fixture('a', 120), b = fixture('b', 120);
  assert.deepEqual([b, a].sort((x, y) => compare(x, y, now)).map(row => row.id), ['a', 'b']);
  assert.deepEqual([{ ...fixture('unknown', 0), scheduledAt: '' }, a].sort((x, y) => compare(x, y, now)).map(row => row.id), ['a', 'unknown']);
  assert.equal(compare(a, a, now), 0);
  assert.equal(compare(a, b, now), -compare(b, a, now));
});

test('browser and first-paint renderers use the shared comparator', () => {
  const prerender = readFileSync(new URL('./prerender-match-list.cjs', import.meta.url), 'utf8');
  assert.match(source, /return compareMatchPriority\(a, b, now\.getTime\(\)\)/);
  assert.match(prerender, /compareMatchPriority\(a, b, now\.getTime\(\)\)/);
  assert.doesNotMatch(source, /if \(state === 'pending'\) return 4/);
});
