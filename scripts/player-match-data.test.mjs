import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshMatchData, resolveFixture, mergeFixture, safeImage } from './player-match-data.mjs';
import { publicMatchId } from '../shared/public-match-id.mjs';
const now = Date.parse('2026-11-27T20:05:00Z');
const row = { source: 'kooora', match_id: 'kooora_2026-11-27_بريست_vs_باريس',
  home_team: 'بريست', away_team: 'باريس', league: 'الدوري الفرنسي', kickoff_time: '2026-11-27T19:45:00Z',
  payload: { status: '1H', score: '1 - 0', homeLogo: 'https://cdn.sportfeeds.io/home.png', awayLogo: 'https://cdn.sportfeeds.io/away.png' } };
const fixture = { fixture: { id: 1234, date: row.kickoff_time, status: { short: '1H', elapsed: 20 },
  referee: 'Referee', venue: { name: 'Stadium', city: 'Brest' } },
  league: { name: 'Ligue 1' }, teams: {
    home: { id: 106, name: 'Brest', logo: 'https://media.api-sports.io/football/teams/106.png' },
    away: { id: 114, name: 'Paris FC', logo: 'https://media.api-sports.io/football/teams/114.png' }
  }, goals: { home: 1, away: 0 },
  statistics: [{ team: { id: 106 }, statistics: [{ type: 'Ball Possession', value: '55%' }] },
    { team: { id: 114 }, statistics: [{ type: 'Ball Possession', value: '45%' }] }],
  events: [{ type: 'Goal', detail: 'Normal Goal', time: { elapsed: 12 }, player: { name: 'Player' }, team: { id: 106 } }],
  lineups: [{ team: { id: 106 }, formation: '4-3-3', coach: { name: 'Coach' }, startXI: [{ player: { name: 'Player', number: 9, grid: '3:2' } }] }]
};
const snapshot = (time = now, rows = [row]) => ({ version: 1, generatedAt: new Date(time).toISOString(), matches: rows });

test('unselected information pages reuse the shared API summary without requesting detailed bundles', async () => {
  const calls = [], client = { mode: 'app-shared-details', request: async (_path, params) => { calls.push(params); return [fixture]; } };
  const first = await refreshMatchData({ snapshot: snapshot(), now, selectedIds: [row.match_id], detailIds: [], client });
  assert.equal(first.publicData.matches[publicMatchId(row.match_id)].dataSource, 'api-football');
  assert.equal(calls.length, 1); assert.equal(calls[0].id, undefined);
  const second = await refreshMatchData({ snapshot: snapshot(), now: now + 60000, state: first.state, selectedIds: [row.match_id], detailIds: [row.match_id], client });
  assert.equal(calls.length, 2); assert.equal(calls[1].id, fixture.fixture.id);
  assert.ok(second.publicData.matches[publicMatchId(row.match_id)].lineups.length);
});

test('all operator-selected match contexts survive beyond twenty without any provider requests', async () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ ...row, match_id: `${row.match_id}_${index}` }));
  const result = await refreshMatchData({ snapshot: snapshot(now, rows), now, selectedIds: rows.map(row => row.match_id) });
  assert.equal(result.diagnostics.selected, 25); assert.equal(Object.keys(result.publicData.matches).length, 25);
  assert.equal(result.diagnostics.apiConfigured, false);
});

test('current selected clubs join their exact bilingual API-Football identities', () => {
  for (const [home, away, apiHome, apiAway] of [
    ['ريال مدريد', 'ديبورتيفو ألافيس', 'Real Madrid', 'Alaves'],
    ['إنتر', 'جنوى', 'Inter', 'Genoa'],
    ['باريس سان جيرمان', 'لوريان', 'Paris Saint Germain', 'Lorient'],
    ['الجيش الملكي', 'مارتيزبورج يونايتد', 'FAR Rabat', 'Durban City'],
    ['نهضة بركان', 'كولومب', 'Renaissance Berkane', 'Colombe'],
    ['إلتشي', 'أتلتيكو مدريد', 'Elche', 'Atletico Madrid'],
    ['شتوتجارت', 'آينتراخت فرانكفورت', 'VfB Stuttgart', 'Eintracht Frankfurt'],
    ['برايتون', 'نيوكاسل يونايتد', 'Brighton', 'Newcastle'],
    ['بيترو أتلتيكو', 'نواذيبو', 'Petro de Luanda', 'نواذيبو'],
    ['الأهلي', 'بريميرو دي أوجوستو', 'Al Ahly', '1º de Agosto'],
    ['الاهلي', 'بريميرو دي اوجوستو', 'Al Ahly', '1º de Agosto'],
  ]) {
    const selected = { ...row, home_team: home, away_team: away };
    const api = { ...fixture, teams: { home: { ...fixture.teams.home, name: apiHome }, away: { ...fixture.teams.away, name: apiAway } } };
    assert.equal(resolveFixture(selected, [api])?.fixture.fixture.id, fixture.fixture.id, `${home} / ${away}`);
  }
});

test('missing API key still exposes both real schedule logos without inventing detailed statistics', async () => {
  const result = await refreshMatchData({ snapshot: snapshot(), now });
  const match = result.publicData.matches[publicMatchId(row.match_id)];
  assert.equal(match.homeLogo, row.payload.homeLogo); assert.equal(match.awayLogo, row.payload.awayLogo);
  assert.equal(match.dataSource, 'kooora'); assert.equal(match.detailsState, 'not_configured');
  assert.deepEqual(match.statistics, []); assert.equal(result.diagnostics.apiConfigured, false);
  assert.ok(!JSON.stringify(result.publicData).includes('quota'));
});

test('lineup portraits use a verified image or positive provider player ID without an extra API call', async () => {
  const details = structuredClone(fixture);
  details.lineups[0].startXI = [
    { player: { id: 278, name: 'With ID', photo: '' } },
    { player: { id: 123, name: 'With photo', photo: 'https://media-1.api-sports.io/football/players/123.png' } },
    { player: { id: 456, name: 'Untrusted photo', photo: 'https://untrusted.test/track.png' } },
    { player: { id: -1, name: 'Invalid ID', photo: 'javascript:alert(1)' } },
    { player: { id: '12/../../x', name: 'Invalid path' } }
  ];
  details.lineups[0].substitutes = [{ player: { id: 789, name: 'Substitute' } }];
  let calls = 0;
  const result = await refreshMatchData({ snapshot: snapshot(), now, client: { request: async () => { calls++; return [details]; } } });
  const lineup = result.publicData.matches[publicMatchId(row.match_id)].lineups[0];
  assert.deepEqual(lineup.startXI.map(player => player.photo), [
    'https://media.api-sports.io/football/players/278.png', 'https://media-1.api-sports.io/football/players/123.png',
    'https://media.api-sports.io/football/players/456.png', '', ''
  ]);
  assert.equal(lineup.substitutes[0].photo, 'https://media.api-sports.io/football/players/789.png');
  assert.equal(calls, 2);
});

test('matching binds the exact two teams and kickoff; Paris FC cannot become PSG or a youth fixture', () => {
  assert.equal(resolveFixture(row, [fixture]).fixture.fixture.id, 1234);
  assert.equal(resolveFixture(row, [{ ...fixture, teams: { ...fixture.teams, away: { id: 85, name: 'Paris Saint Germain' } } }]), null);
  assert.equal(resolveFixture(row, [{ ...fixture, fixture: { ...fixture.fixture, date: '2026-11-27T20:30:00Z' } }]), null);
  assert.equal(resolveFixture(row, [{ ...fixture, league: { name: 'Ligue 1 U19' } }]), null);
  assert.equal(resolveFixture(row, [fixture, { ...fixture, fixture: { ...fixture.fixture, id: 1235 } }]), null);
});

test('source English aliases survive local aliases and require both teams with the same kickoff', () => {
  const input = { ...row, home_team: 'اسم المصدر الأول', away_team: 'اسم المصدر الثاني',
    payload: { homeTeamEnglish: 'Different display', awayTeamEnglish: 'Different away display',
      homeTeamEnglishAliases: ['Brest'], awayTeamEnglishAliases: ['Paris FC'] } };
  assert.equal(resolveFixture(input, [fixture])?.fixture.fixture.id, 1234);
  assert.equal(resolveFixture(input, [{ ...fixture, teams: { ...fixture.teams, away: { id: 99, name: 'Other Club' } } }]), null);
});

test('club prefixes, accents and founding years normalize without confusing opponents or team orientation', () => {
  for (const [home, away, apiHome, apiAway] of [
    ['Freiburg', 'RB Leipzig', 'SC Freiburg', 'RB Leipzig'],
    ['Hoffenheim', 'Augsburg', '1899 Hoffenheim', 'FC Augsburg'],
    ['Deportivo de A Coruna', 'Barcelona', 'Deportivo La Coruña', 'Barcelona'],
    ['Fulham', 'AFC Bournemouth', 'Fulham', 'Bournemouth']
  ]) {
    const source = { ...row, home_team: 'اسم عربي', away_team: 'اسم آخر', payload: { homeTeamEnglish: home, awayTeamEnglish: away } };
    const api = { ...fixture, teams: { home: { id: 1, name: apiHome }, away: { id: 2, name: apiAway } } };
    assert.equal(resolveFixture(source, [api])?.reverse, false, home);
    assert.equal(resolveFixture(source, [{ ...api, league: { name: 'U19 League' } }]), null);
    assert.equal(resolveFixture(source, [{ ...api, teams: { ...api.teams, away: { id: 3, name: 'Another Club' } } }]), null);
  }
});

test('API-Football cannot end playback before Kooora confirms the final status', async () => {
  const apiFinal = { ...fixture, fixture: { ...fixture.fixture, status: { short: 'FT' } } };
  const client = { mode: 'app-shared-details', request: async () => [apiFinal] };
  const live = await refreshMatchData({ snapshot: snapshot(), now, client });
  assert.equal(live.publicData.matches[publicMatchId(row.match_id)].playbackState, 'live');
  const endedRow = { ...row, payload: { ...row.payload, status: 'RESULT', isLive: false, isFinished: true,
    finishConfirmedAt: new Date(now).toISOString() } };
  const ended = await refreshMatchData({ snapshot: snapshot(now, [endedRow]), now, client });
  assert.equal(ended.publicData.matches[publicMatchId(row.match_id)].playbackState, 'ended');
  assert.equal(ended.publicData.matches[publicMatchId(row.match_id)].finishConfirmedBy, 'kooora');
});

test('fresh local shared summaries recover metadata during HTTP backoff without spending detail quota', async () => {
  let calls = 0;
  const client = { mode: 'app-shared-details', cachedFixtures: async () => ({ checkedAt: now, fixtures: [fixture] }),
    request: async () => { calls++; throw Error('HTTP remains blocked'); } };
  const result = await refreshMatchData({ snapshot: snapshot(), now, client, state: { failures: { [row.match_id]: now + 15 * 60000 } } });
  assert.equal(calls, 0);
  assert.equal(result.publicData.matches[publicMatchId(row.match_id)].dataSource, 'api-football');
  assert.equal(result.publicData.matches[publicMatchId(row.match_id)].lineups.length, 1);
});

test('one lookup and one bundled detail request serve subsequent worker runs without viewer-triggered calls', async () => {
  const calls = [];
  const client = { request: async (path, params) => { calls.push([path, params]); return [fixture]; } };
  const first = await refreshMatchData({ snapshot: snapshot(), client, now });
  assert.equal(calls.length, 2);
  const match = first.publicData.matches[publicMatchId(row.match_id)];
  assert.equal(match.dataSource, 'api-football'); assert.equal(match.homeTeamId, 106);
  assert.equal(match.score, '1 - 0'); assert.equal(match.venue, 'Stadium'); assert.equal(match.events[0].team, 'بريست');
  assert.equal(match.lineups[0].startXI[0].name, 'Player');
  await refreshMatchData({ snapshot: snapshot(now + 120000), state: first.state, client, now: now + 120000 });
  assert.equal(calls.length, 2);
  const next = await refreshMatchData({ snapshot: snapshot(now + 600000), state: first.state, client, now: now + 600000 });
  assert.equal(calls.length, 3); assert.equal(next.diagnostics.matched, 1);
});

test('a pre-event lookup does not prevent the one pre-match detailed warmup', async () => {
  const early = now - 3 * 60 * 60000, calls = [];
  const client = { request: async (path, params) => { calls.push(params); return [{ ...fixture, fixture: { ...fixture.fixture, status: { short: 'NS' } } }]; } };
  const first = await refreshMatchData({ snapshot: snapshot(early), now: early, client });
  assert.equal(calls.length, 1);
  const pregame = Date.parse(row.kickoff_time) - 20 * 60000;
  const second = await refreshMatchData({ snapshot: snapshot(pregame), state: first.state, now: pregame, client });
  assert.equal(calls.length, 2);
  await refreshMatchData({ snapshot: snapshot(pregame + 120000), state: second.state, now: pregame + 120000, client });
  assert.equal(calls.length, 2);
});

test('finished fixture is fetched once, while request failures preserve context and back off', async () => {
  let calls = 0;
  const ended = { ...fixture, fixture: { ...fixture.fixture, status: { short: 'FT' } } };
  const client = { request: async () => { calls++; return [ended]; } };
  const first = await refreshMatchData({ snapshot: snapshot(), now, client });
  await refreshMatchData({ snapshot: snapshot(now + 3600000), state: first.state, now: now + 3600000, client });
  assert.equal(calls, 2);
  const broken = { request: async () => { calls++; throw new Error('quota exhausted'); } };
  const failed = await refreshMatchData({ snapshot: snapshot(), now, client: broken });
  const before = calls;
  const retry = await refreshMatchData({ snapshot: snapshot(now + 120000), state: failed.state, now: now + 120000, client: broken });
  assert.equal(calls, before); assert.equal(retry.publicData.matches[publicMatchId(row.match_id)].homeTeam, 'بريست');
});

test('stale schedules cannot spend quota, and expired or malformed schedules are rejected', async () => {
  const client = { request: () => { throw new Error('must not request'); } };
  const result = await refreshMatchData({ snapshot: snapshot(now - 3600000), now, client });
  assert.equal(result.publicData.matches[publicMatchId(row.match_id)].snapshotStale, true);
  await assert.rejects(refreshMatchData({ snapshot: snapshot(now - 49 * 3600000), now, client }), /expired/);
  assert.equal(safeImage('javascript:alert(1)'), ''); assert.equal(safeImage('https://evil.test/logo.png'), '');
});

test('reversed provider orientation does not swap team logos, scores or statistics incorrectly', () => {
  const reversed = { ...fixture, teams: { home: fixture.teams.away, away: fixture.teams.home }, goals: { home: 0, away: 1 } };
  const found = resolveFixture(row, [reversed]); assert.equal(found.reverse, true);
  const match = mergeFixture({ homeTeam: 'بريست', awayTeam: 'باريس', playbackState: 'live' }, { ...found, checkedAt: now }, now);
  assert.equal(match.homeTeamId, 106); assert.equal(match.score, '1 - 0');
  assert.match(match.homeLogo, /106\.png$/); assert.equal(match.statistics[0].statistics[0].value, '55%');
});

test('selected finished match context survives the source midnight rollover but expires after 48 hours', async () => {
  const ended = { ...row, payload: { ...row.payload, status: 'RESULT', isFinished: true } };
  const first = await refreshMatchData({ snapshot: snapshot(now, [ended]), now });
  const later = now + 4 * 3600000;
  const retained = await refreshMatchData({ snapshot: snapshot(later, []), state: first.state, now: later });
  const match = retained.publicData.matches[publicMatchId(row.match_id)];
  assert.equal(match.homeTeam, row.home_team); assert.equal(match.playbackState, 'ended');
  assert.equal(match.score, row.payload.score); assert.equal(match.snapshotStale, true);
  const expired = await refreshMatchData({ snapshot: snapshot(now + 49 * 3600000, []), state: retained.state, now: now + 49 * 3600000 });
  assert.deepEqual(expired.publicData.matches, {});
});

test('cache-only discovery retries an initially missing fixture without a six-hour negative cache', async () => {
  let available = false, calls = 0;
  const client = { mode: 'app-cache-only', request: async () => { calls++; return available ? [fixture] : []; } };
  const first = await refreshMatchData({ snapshot: snapshot(), now, client });
  available = true;
  const later = now + 11 * 60000;
  const second = await refreshMatchData({ snapshot: snapshot(later), state: first.state, now: later, client });
  assert.equal(calls, 3); assert.equal(second.diagnostics.matched, 1);
  assert.equal(second.publicData.matches[publicMatchId(row.match_id)].sourceMode, 'app-cache-only');
});

test('a mapped summary without lineups is enriched immediately instead of waiting for the score refresh interval', async () => {
  const summary = { ...fixture, lineups: undefined, statistics: undefined, events: undefined };
  const first = await refreshMatchData({ snapshot: snapshot(), now,
    client: { mode: 'app-cache-only', request: async () => [summary] } });
  let calls = 0;
  const next = await refreshMatchData({ snapshot: snapshot(now + 60000), now: now + 60000, state: first.state,
    client: { mode: 'app-shared-details', request: async () => { calls++; return [fixture]; } } });
  assert.equal(calls, 1);
  assert.equal(next.publicData.matches[publicMatchId(row.match_id)].lineups[0].startXI[0].name, 'Player');
});
