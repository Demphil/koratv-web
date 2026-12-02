import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DEFAULT_STREAM_OPENS_BEFORE_MINUTES, frontendMatchState, matchPlaybackState, sourceMatchState, matchDisplayState } from '../shared/match-lifecycle.mjs';

test('the frontend opens at 30 minutes even when cached metadata says upcoming', () => {
  assert.equal(DEFAULT_STREAM_OPENS_BEFORE_MINUTES, 30);
  for (const status of ['FIXTURE', 'NS', '']) {
    const match = { status, playbackState: 'upcoming' };
    assert.equal(frontendMatchState(match, 30 + 1 / 60000), 'upcoming');
    assert.equal(frontendMatchState(match, 30), 'live');
    assert.equal(frontendMatchState(match, 29), 'live');
    assert.equal(frontendMatchState(match, -1), 'live');
  }
});

test('the default wait dialog cannot show the retired 20-minute promise', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../assets/js/matches.js', import.meta.url), 'utf8');
  assert.doesNotMatch(html + source, /20 دقيقة|بعشرين دقيقة/);
  assert.match(html, /قبل البداية بـ 30 دقيقة/);
});

test('finished and unavailable matches stay closed during the preparation window', () => {
  for (const status of ['FT', 'RESULT', 'PEN']) {
    assert.equal(frontendMatchState({ status, playbackState: 'live' }, 20), 'ended');
  }
  for (const status of ['PST', 'POSTPONED', 'CANC', 'ABD']) {
    assert.equal(frontendMatchState({ status, playbackState: 'live' }, 20), 'upcoming');
  }
  assert.equal(frontendMatchState({ playbackState: 'ended' }, 20), 'ended');
  assert.equal(frontendMatchState({ playbackState: 'upcoming' }, NaN), 'upcoming');
  assert.equal(frontendMatchState({ status: 'HT' }, -240), 'live');
});

test('frontend and protected playback share the same opening boundary', () => {
  const kickoff = Date.parse('2026-11-17T21:00:00Z');
  const row = { kickoff_time: new Date(kickoff).toISOString(), payload: { status: 'FIXTURE' } };
  for (const minutes of [31, 30.001, 30, 29, 0]) {
    assert.equal(matchPlaybackState(row, { now: kickoff - minutes * 60000 }),
      frontendMatchState({ ...row.payload, playbackState: 'upcoming' }, minutes));
  }
});

test('a stale disabled card rechecks the clock on click at the exact 30-minute boundary', () => {
  const source = readFileSync(new URL('../assets/js/matches.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function setupSecurePlayerLinks('), source.indexOf('function matchRenderSignature('));
  const kickoff = Date.parse('2026-12-02T19:30:00Z');
  const match = { matchId: 'selected', selectedForBroadcast: true, scheduledAt: new Date(kickoff).toISOString() };
  let now = kickoff - 31 * 60000, onClick, closed = 0;
  const opened = [], messages = [];
  const currentCard = row => {
    const ready = row.selectedForBroadcast && frontendMatchState(row, (kickoff - now) / 60000) === 'live';
    return { getAttribute: () => ready ? 'https://medic.cymru/739184.html?match=123' : '#wait-modal',
      hasAttribute: () => ready, dataset: { disabledReason: 'upcoming' } };
  };
  const context = vm.createContext({ waitingMatchId: '', displayedMatches: { today: [match], tomorrow: [] },
    matchIdentity: row => row.matchId, createMatchElement: currentCard,
    document: { addEventListener: (_name, callback) => { onClick = callback; } },
    window: { closeWaitModal: () => { closed++; }, open: (...args) => opened.push(args),
      openWaitModal: message => messages.push(message) } });
  vm.runInContext(`${block};setupSecurePlayerLinks()`, context);
  const staleLink = { dataset: { disabledReason: 'status_pending' },
    querySelector: () => ({ dataset: { matchId: 'selected' } }) };
  const click = () => onClick({ preventDefault() {}, target: { closest: () => staleLink } });
  click(); assert.equal(opened.length, 0); assert.match(messages[0], /بثلاثين دقيقة/);
  now = kickoff - 30 * 60000;
  click(); assert.equal(opened.length, 1); assert.equal(closed, 1);
  assert.equal(opened[0][0], 'https://medic.cymru/739184.html?match=123');
  assert.equal(opened[0][2], 'noopener,noreferrer');
});

test('the old waiting dialog closes when its selected match opens without a network refresh', () => {
  const source = readFileSync(new URL('../assets/js/matches.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function refreshWaitingMatch('), source.indexOf('function matchRenderSignature('));
  let ready = false, closed = 0;
  const context = vm.createContext({ waitingMatchId: 'selected', displayedMatches: { today: [{ matchId: 'selected' }], tomorrow: [] },
    matchIdentity: row => row.matchId, createMatchElement: () => ({ hasAttribute: () => ready }),
    window: { closeWaitModal: () => { closed++; } } });
  vm.runInContext(block, context);
  context.refreshWaitingMatch(); assert.equal(closed, 0);
  ready = true; context.refreshWaitingMatch(); assert.equal(closed, 1);
  assert.match(source.slice(source.indexOf('function renderMatchCollections('), source.indexOf('let renderRequest =')), /refreshWaitingMatch\(\)/);
});

test('the rendered card links to the player before kickoff, not to the wait dialog', () => {
  const source = readFileSync(new URL('../assets/js/matches.js', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('function renderMatch('), source.indexOf('function normalizeMatchName('));
  const render = vm.runInNewContext(`${block};renderMatch`, {
    frontendMatchState, sourceMatchState, matchDisplayState, matchStartDate: match => new Date(match.scheduledAt),
    opaqueWatchId: () => '123', playerUrlForMatch: () => 'https://fabor.sbs/739184.html?match=123',
    scoreMarkup: value => value, cleanScore: value => value, cleanText: value => value || '',
    renderLiveData: () => '', renderApiFootballMap: () => '',
  });
  const match = { matchId: 'pre-match', selectedForBroadcast: true, status: 'FIXTURE', playbackState: 'upcoming',
    homeTeam: { name: 'Home' }, awayTeam: { name: 'Away' }, score: 'VS' };
  const renderAt = minutes => render({ ...match, scheduledAt: new Date(Date.now() + minutes * 60000).toISOString() });
  assert.match(renderAt(29), /href="https:\/\/fabor\.sbs\/739184\.html\?match=123"/);
  assert.doesNotMatch(renderAt(29), /href="#wait-modal"/);
  assert.match(renderAt(31), /href="#wait-modal"/);
  const confirmedLive = render({ ...match, status: 'LIVE', scheduledAt: new Date(Date.now() + 60000).toISOString() });
  assert.match(confirmedLive, /جارية/);
  assert.doesNotMatch(confirmedLive, /قريباً/);
  const stale = render({ ...match, selectedForBroadcast: false, scheduleOnly: true, status: 'LIVE', scheduledAt: new Date(Date.now() - 60000).toISOString() });
  assert.match(stale, /view=details|data-information-match-id=/);
  assert.doesNotMatch(stale, /href="#wait-modal"/);
  assert.doesNotMatch(stale, /data-secure-match-id=/);
  const selected = render({ ...match, selectedForBroadcast: true, scheduleOnly: true,
    scheduledAt: new Date(Date.now() + 29 * 60000).toISOString() });
  assert.match(selected, /data-secure-match-id=/);
  assert.match(selected, /match-watch-action/);
  const tooEarly = render({ ...match, selectedForBroadcast: true, scheduleOnly: true,
    scheduledAt: new Date(Date.now() + 31 * 60000).toISOString() });
  assert.doesNotMatch(tooEarly, /data-secure-match-id=/);
  const finished = render({ ...match, selectedForBroadcast: true, status: 'RESULT',
    scheduledAt: new Date(Date.now() - 90 * 60000).toISOString() });
  assert.doesNotMatch(finished, /data-secure-match-id=/);
  const unselected = render({ ...match, selectedForBroadcast: false, status: 'LIVE',
    scheduledAt: new Date(Date.now() - 60000).toISOString() });
  assert.doesNotMatch(unselected, /data-secure-match-id=|match-watch-action/);
  assert.match(unselected, /view=details/);
  assert.doesNotMatch(unselected, /href="#wait-modal"/);
  assert.match(source.slice(source.indexOf('function matchRenderSignature('), source.indexOf('function createMatchElement(')), /match\.selectedForBroadcast === true/);
});
