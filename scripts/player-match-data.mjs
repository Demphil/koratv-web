import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createApiFootballClient } from '../secure-streaming/scripts/api-football-client.mjs';
import { SELECTED_BROADCAST_IDS, validateBroadcastSelection } from '../shared/broadcast-selection.mjs';
import { publicMatchId } from '../shared/public-match-id.mjs';
import { sameFixture, teamIdentity } from '../shared/match-broadcasts.mjs';
import { sourceMatchState } from '../shared/match-lifecycle.mjs';
import { normalizeTeamName } from '../shared/league-whitelist.mjs';
import { createAppCacheClient } from './player-app-cache.mjs';
import { readAdNetworkHealth } from './player-ad-health.mjs';
import { readInformationDemand } from './player-information-demand.mjs';

const MINUTE = 60000;
const aliases = new Map([
  ['بريست', ['Brest', 'Stade Brestois 29']], ['باريس', ['Paris FC']],
  ['فينيسيا', ['Venezia']], ['بولونيا', ['Bologna']],
  ['ليفانتي', ['Levante']], ['راسينج سانتاندير', ['Racing Santander', 'Racing']],
  ['نوتنجهام فوريست', ['Nottingham Forest']], ['تشيلسي', ['Chelsea']],
  ['الاتفاق', ['Al-Ettifaq', 'Al Ettifaq']], ['الهلال', ['Al-Hilal Saudi FC', 'Al Hilal', 'Al-Hilal']],
  ['ريال بيتيس', ['Real Betis', 'Betis']], ['رايو فاليكانو', ['Rayo Vallecano']],
  ['كولن', ['FC Koln', 'FC Köln', '1. FC Köln']], ['إيلفيرسبيرج', ['SV Elversberg', 'Elversberg']],
  ['هامبورج', ['Hamburger SV', 'Hamburg']], ['بايرن ميونخ', ['Bayern Munich', 'Bayern München']],
  ['الحزم', ['Al Hazm', 'Al-Hazm']], ['النصر', ['Al Nassr', 'Al-Nassr']],
  ['برايتون', ['Brighton', 'Brighton & Hove Albion']],
  ['بيترو أتلتيكو', ['Petro Atletico', 'Petro de Luanda']],
  ['بريميرو دي أوجوستو', ['Primeiro de Agosto', '1º de Agosto']]
]);
const normalizedAliases = new Map([...aliases].map(([name, values]) => [normalizeTeamName(name), values]));
const aliasesFor = name => normalizedAliases.get(normalizeTeamName(name)) || [];
const text = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const number = value => value != null && Number.isFinite(Number(value)) ? Number(value) : null;
const imageHosts = new Set(['cdn.sportfeeds.io', 'media.api-sports.io', 'media-1.api-sports.io', 'media-2.api-sports.io', 'media-3.api-sports.io']);
export function safeImage(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && imageHosts.has(url.hostname)
    && !url.username && !url.password ? url.href : ''; } catch { return ''; }
}

function names(row, side) {
  return [row[`${side}_team`], row.payload?.[`${side}TeamEnglish`],
    ...(row.payload?.[`${side}TeamEnglishAliases`] || []), ...aliasesFor(row[`${side}_team`])]
    .filter(name => typeof name === 'string').map(name => teamIdentity(name, row));
}

function clubName(value) {
  if (typeof value !== 'string' || !/[a-z]/i.test(value) || /[\u0600-\u06ff]/.test(value)) return '';
  const words = value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/);
  return words.filter(word => !['fc', 'cf', 'sc', 'afc', 'ac', 'as', 'club', 'de', 'la', 'a'].includes(word)
    && !/^(?:18|19|20)\d{2}$/.test(word)).join(' ');
}

function canonicalRow(row) {
  const variants = side => [...new Set([row[`${side}_team`], row.payload?.[`${side}TeamEnglish`],
    ...(row.payload?.[`${side}TeamEnglishAliases`] || [])].map(clubName).filter(Boolean))];
  const home = variants('home'), away = variants('away');
  return { ...row, home_team: home[0] || row.home_team, away_team: away[0] || row.away_team,
    payload: { homeTeamEnglishAliases: home, awayTeamEnglishAliases: away } };
}

export function resolveFixture(row, fixtures) {
  const enriched = { ...row, payload: { ...row.payload,
    homeTeamEnglishAliases: [...new Set([...(row.payload?.homeTeamEnglishAliases || []), ...aliasesFor(row.home_team)])],
    awayTeamEnglishAliases: [...new Set([...(row.payload?.awayTeamEnglishAliases || []), ...aliasesFor(row.away_team)])] } };
  const canonical = canonicalRow(enriched);
  const matches = fixtures.filter(item => {
    if (!Number.isSafeInteger(item?.fixture?.id) || item.fixture.id <= 0) return false;
    const candidate = { home_team: item.teams?.home?.name, away_team: item.teams?.away?.name,
      kickoff_time: item.fixture.date, league: item.league?.name, payload: {} };
    return sameFixture(enriched, candidate) || sameFixture(canonical, canonicalRow(candidate));
  });
  if (matches.length !== 1) return null;
  const apiHome = matches[0].teams.home.name;
  const reverse = !names(row, 'home').includes(teamIdentity(apiHome, row))
    && ![canonical.home_team, ...(canonical.payload.homeTeamEnglishAliases || [])].includes(clubName(apiHome));
  return { fixture: matches[0], reverse };
}

function baseMatch(row, generatedAt, now) {
  const p = row.payload || {}, state = sourceMatchState(p);
  return {
    matchId: row.match_id, publicMatchId: publicMatchId(row.match_id),
    homeTeam: text(row.home_team), awayTeam: text(row.away_team), league: text(row.league),
    scheduledAt: row.kickoff_time, homeLogo: safeImage(p.homeLogo), awayLogo: safeImage(p.awayLogo),
    score: /^\d+\s*-\s*\d+$/.test(p.score || '') ? p.score : 'VS',
    playbackState: state, liveMinute: number(p.liveMinute), liveExtraMinute: number(p.liveExtraMinute) || 0,
    channelName: text(row.channel || p.channel), dataSource: 'kooora', detailsState: 'pending',
    scheduleUpdatedAt: new Date(generatedAt).toISOString(), snapshotStale: now - generatedAt > 30 * MINUTE,
    finishConfirmedBy: state === 'ended' ? 'kooora' : '', finishConfirmedAt: state === 'ended' ? p.finishConfirmedAt || p.sourceCheckedAt || '' : '',
    statistics: [], events: [], goals: [], lineups: [], players: [],
    detailStates: { lineups: 'pending' }, eventDetailsLoaded: false
  };
}

export function mergeFixture(base, entry, now) {
  const f = entry.fixture, side = key => f.teams[entry.reverse ? key === 'home' ? 'away' : 'home' : key];
  const state = sourceMatchState({ status: f.fixture.status?.short });
  const sharedCache = entry.sourceMode?.startsWith('app-');
  const fresh = entry.final || now - entry.checkedAt <= 20 * MINUTE;
  const regresses = base.playbackState === 'ended' && state !== 'ended'
    || base.playbackState === 'live' && state === 'upcoming';
  const home = side('home'), away = side('away');
  const teamName = id => id === home.id ? base.homeTeam : id === away.id ? base.awayTeam : '';
  const statistics = [home, away].map(team => {
    const group = (f.statistics || []).find(item => item.team?.id === team.id);
    return { team: teamName(team.id), statistics: (group?.statistics || []).slice(0, 40)
      .map(item => ({ type: text(item.type), value: typeof item.value === 'number' ? item.value : item.value == null ? null : text(item.value, 40) })) };
  });
  const events = (f.events || []).slice(0, 100).map(event => ({
    type: text(event.type, 32), detail: text(event.detail), player: text(event.player?.name), assist: text(event.assist?.name),
    team: teamName(event.team?.id), elapsed: number(event.time?.elapsed), extra: number(event.time?.extra)
  }));
  const player = item => {
    const id = item.player?.id;
    return { name: text(item.player?.name), number: number(item.player?.number), grid: text(item.player?.grid, 12),
      photo: safeImage(item.player?.photo) || (Number.isSafeInteger(id) && id > 0
        ? `https://media.api-sports.io/football/players/${id}.png` : '') };
  };
  const lineups = (f.lineups || []).slice(0, 2).map(item => ({
    teamId: number(item.team?.id), team: teamName(item.team?.id), formation: text(item.formation, 32),
    coach: text(item.coach?.name), coachPhoto: safeImage(item.coach?.photo),
    startXI: (item.startXI || []).slice(0, 11).map(player), substitutes: (item.substitutes || []).slice(0, 25).map(player)
  }));
  const cardCount = type => Object.fromEntries(['home', 'away'].map((key, index) => [key,
    number(statistics[index].statistics.find(item => item.type === type)?.value)]));
  const scoreHome = f.goals?.[entry.reverse ? 'away' : 'home'], scoreAway = f.goals?.[entry.reverse ? 'home' : 'away'];
  return {
    ...base, dataSource: 'api-football', sourceFixtureId: f.fixture.id,
    homeTeamId: home.id, awayTeamId: away.id, homeTeamEnglish: text(home.name), awayTeamEnglish: text(away.name),
    homeLogo: safeImage(home.logo) || base.homeLogo, awayLogo: safeImage(away.logo) || base.awayLogo,
    ...(fresh && !regresses ? { liveMinute: number(f.fixture.status?.elapsed),
      liveExtraMinute: number(f.fixture.status?.extra) || 0,
      score: number(scoreHome) != null && number(scoreAway) != null ? `${scoreHome} - ${scoreAway}` : 'VS' } : {}),
    referee: text(f.fixture.referee), venue: text(f.fixture.venue?.name), venueCity: text(f.fixture.venue?.city),
    statistics: statistics.some(group => group.statistics.length) ? statistics : [], events,
    goals: events.filter(event => event.type === 'Goal' && !/missed|cancelled/i.test(event.detail))
      .map(event => ({ ...event, minute: event.elapsed })), lineups,
    yellowCards: cardCount('Yellow Cards'), redCards: cardCount('Red Cards'),
    eventDetailsLoaded: Array.isArray(f.events), detailsState: fresh ? 'ready' : 'stale',
    detailStates: { lineups: lineups.some(item => item.startXI.length) ? 'ready' : 'pending' },
    detailsUpdatedAt: new Date(entry.checkedAt).toISOString(), detailsStale: !fresh || sharedCache,
    sourceMode: entry.sourceMode || 'direct'
  };
}

export async function refreshMatchData({ snapshot, state = {}, client = null, now = Date.now(), selectedIds = SELECTED_BROADCAST_IDS, detailIds = selectedIds }) {
  const generatedAt = Date.parse(snapshot?.generatedAt);
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.matches) || snapshot.matches.length > 5000
    || !Number.isFinite(generatedAt) || generatedAt > now + 5 * MINUTE || now - generatedAt > 48 * 60 * MINUTE) {
    throw new Error('Invalid or expired local schedule');
  }
  const selected = new Set(selectedIds);
  const requestedDetails = new Set(detailIds);
  const priority = new Map(detailIds.map((id, index) => [id, index]));
  const currentRows = snapshot.matches.filter(row => row.source === 'kooora' && selected.has(row.match_id)
    && row.home_team && row.away_team && Number.isFinite(Date.parse(row.kickoff_time)));
  state = { entries: state.entries || {}, discovery: state.discovery || {}, failures: state.failures || {}, selectedRows: state.selectedRows || {} };
  for (const row of currentRows) state.selectedRows[row.match_id] = { ...row, scheduleSnapshotAt: snapshot.generatedAt };
  state.selectedRows = Object.fromEntries(Object.entries(state.selectedRows).filter(([id, row]) => selected.has(id)
    && Number.isFinite(Date.parse(row.kickoff_time)) && Math.abs(now - Date.parse(row.kickoff_time)) <= 48 * 60 * MINUTE));
  const rows = Object.values(state.selectedRows).sort((a, b) => (priority.get(a.match_id) ?? Infinity) - (priority.get(b.match_id) ?? Infinity));
  const output = {}, diagnostics = { selected: rows.length, apiConfigured: Boolean(client), matched: 0, errors: 0 };
  const localSummaries = new Map();
  for (const row of rows) {
    const id = row.match_id, kickoff = Date.parse(row.kickoff_time), day = new Date(kickoff).toISOString().slice(0, 10);
    const contextAt = Date.parse(row.scheduleSnapshotAt) || generatedAt;
    let entry = state.entries[id];
    const inWindow = now >= kickoff - 6 * 60 * MINUTE && now <= kickoff + 24 * 60 * MINUTE;
    const shared = client?.mode?.startsWith('app-');
    if (shared && client.cachedFixtures) {
      if (!localSummaries.has(day)) localSummaries.set(day, await client.cachedFixtures(day));
      const summary = localSummaries.get(day), found = summary && resolveFixture(row, summary.fixtures);
      if (found && (!entry || summary.checkedAt > entry.checkedAt)) {
        if (entry?.fixture?.fixture?.id === found.fixture.fixture.id) {
          for (const field of ['lineups', 'statistics', 'events']) if (!found.fixture[field]?.length && entry.fixture[field]?.length) found.fixture[field] = entry.fixture[field];
        }
        entry = state.entries[id] = { ...entry, ...found, checkedAt: summary.observedAt?.[found.fixture.fixture.id] || summary.checkedAt,
          sourceMode: client.mode, final: Boolean(entry?.final) && sourceMatchState({ status: found.fixture.fixture.status?.short }) === 'ended' };
      }
    }
    const failureExpired = !(state.failures[id] > now);
    const incompleteFinal = shared && entry?.final && now - kickoff <= 6 * 60 * MINUTE
      && ['statistics', 'lineups', 'events'].some(field => !Array.isArray(entry.fixture[field]))
      && now - entry.checkedAt >= 30 * MINUTE;
    const missingSharedDetails = client?.mode === 'app-shared-details' && entry && !entry.final
      && ['lineups', 'statistics', 'events'].some(field => !entry.fixture[field]?.length);
    const wantsDetails = requestedDetails.has(id) && (incompleteFinal || missingSharedDetails || now >= kickoff - 30 * MINUTE && (!entry?.final || !entry?.detailed)
      && (!entry?.detailed || now >= kickoff && now - entry.checkedAt >= 10 * MINUTE));
    const needsSummary = !entry || shared && !entry.final && now - entry.checkedAt >= 10 * MINUTE;
    if (client && (shared || now - contextAt <= 30 * MINUTE) && inWindow && failureExpired && (needsSummary || wantsDetails)) {
      try {
        let found = !needsSummary && entry && { fixture: entry.fixture, reverse: entry.reverse };
        if (!found) {
          let discovery = state.discovery[day];
          const discoveryTtl = shared ? 10 * MINUTE : 6 * 60 * MINUTE;
          if (!discovery || now - discovery.checkedAt >= discoveryTtl) {
            const fixtures = await client.request('/fixtures', { date: day, timezone: 'UTC' }, { ttlMs: discoveryTtl });
            discovery = state.discovery[day] = { checkedAt: now, fixtures };
          }
          found = resolveFixture(row, discovery.fixtures);
        }
        if (found && wantsDetails) {
          const detail = await client.request('/fixtures', { id: found.fixture.fixture.id }, { ttlMs: 10 * MINUTE });
          const verified = resolveFixture(row, detail);
          if (!verified || verified.fixture.fixture.id !== found.fixture.fixture.id) throw new Error('Fixture identity changed');
          found = verified;
        }
        if (found) {
          if (!wantsDetails && entry?.detailed && entry.fixture?.fixture?.id === found.fixture.fixture.id) {
            for (const field of ['lineups', 'statistics', 'events']) if (!found.fixture[field]?.length && entry.fixture[field]?.length) found.fixture[field] = entry.fixture[field];
          }
          entry = state.entries[id] = { ...found, checkedAt: now, detailed: wantsDetails || Boolean(entry?.detailed), sourceMode: client.mode || 'direct',
            final: wantsDetails && sourceMatchState({ status: found.fixture.fixture.status?.short }) === 'ended' };
        }
      } catch {
        diagnostics.errors++; state.failures[id] = now + 15 * MINUTE;
      }
    }
    const base = baseMatch(row, contextAt, now);
    if (entry) diagnostics.matched++;
    output[base.publicMatchId] = entry ? mergeFixture(base, entry, now) : { ...base, detailsState: client ? 'unmatched_fixture' : 'not_configured' };
  }
  state.entries = Object.fromEntries(Object.entries(state.entries).filter(([id]) => selected.has(id)));
  state.failures = Object.fromEntries(Object.entries(state.failures).filter(([id]) => selected.has(id)));
  state.discovery = Object.fromEntries(Object.entries(state.discovery).filter(([, value]) => now - value.checkedAt < 48 * 60 * MINUTE));
  return { state, diagnostics, publicData: { version: 1, generatedAt: new Date(now).toISOString(),
    scheduleGeneratedAt: snapshot.generatedAt, refreshAfterSeconds: 120, matches: output } };
}

async function readJson(filename, maxBytes = 4 * 1024 * 1024) {
  const data = await readFile(filename);
  if (data.byteLength > maxBytes) throw new Error('Local JSON size limit exceeded');
  return JSON.parse(data.toString('utf8'));
}
async function atomicJson(filename, data, mode) {
  await mkdir(dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(data), { mode });
  await rename(temporary, filename);
}

async function main() {
  const env = process.env, directory = env.PLAYER_MATCH_DATA_DIR || '/var/lib/koratv-match-data';
  const key = env.API_FOOTBALL_KEY || '';
  const client = env.PLAYER_MATCH_APP_ORIGIN ? createAppCacheClient({ origin: env.PLAYER_MATCH_APP_ORIGIN,
    publicKey: env.PLAYER_MATCH_APP_PUBLIC_KEY, cacheDir: join(directory, 'shared-app-cache'), withDetails: true })
    : key ? createApiFootballClient({ key, baseUrl: 'https://v3.football.api-sports.io',
    cacheDir: join(directory, 'api-cache'), dailyBudget: Math.min(60, Math.max(1, Number(env.PLAYER_API_DAILY_BUDGET || 60))),
    quotaReserve: Math.max(20, Number(env.PLAYER_API_QUOTA_RESERVE || 20)),
    minIntervalMs: 6500, timeoutMs: 8000, retries: 0 }) : null;
  let state;
  try { state = await readJson(join(directory, 'state.json'), 16 * 1024 * 1024); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch('http://127.0.0.1:8795/api/broadcast-control?view=selection', { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw Error('Selection unavailable');
  const selection = validateBroadcastSelection(await response.json());
  const schedule = await readJson(env.PLAYER_MATCH_SCHEDULE || '/var/lib/koratv-public/matches.json');
  let informationDemand = [];
  try { informationDemand = await readInformationDemand('/var/lib/koratv-admin/match-information-demand.json'); } catch {}
  const detailIds = [...new Set([...selection.matches, ...informationDemand.map(row => row.id)])];
  const selectedIds = [...new Set([...selection.matches, ...schedule.matches.filter(row => row.source === 'kooora').map(row => row.match_id || row.id)])];
  if (client?.warmCatalogs) await client.warmCatalogs(schedule.matches.filter(row => row.source === 'kooora')
    .map(row => row.kickoff_time?.slice(0, 10)).filter(Boolean));
  const result = await refreshMatchData({ snapshot: schedule, state, client, selectedIds, detailIds });
  result.publicData.supportNetwork = await readAdNetworkHealth();
  await atomicJson(join(directory, 'state.json'), result.state, 0o600);
  await atomicJson(env.PLAYER_MATCH_OUTPUT || '/var/lib/koratv-public/match-details.json', result.publicData, 0o644);
  console.log(JSON.stringify({ event: 'player_match_data_refreshed', ...result.diagnostics, quota: client?.quota() || null }));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error(JSON.stringify({ event: 'player_match_data_failed' })); process.exitCode = 1; });
}
