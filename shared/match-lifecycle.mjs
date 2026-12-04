const endedStatuses = new Set(['RESULT', 'FINISHED', 'ENDED', 'FULL TIME', 'FT', 'AET', 'PEN', 'MATCH FINISHED', 'انتهت', 'انتهى', 'نهاية المباراة']);
const liveStatuses = new Set(['LIVE', '1H', 'HT', '2H', 'ET', 'BT', 'P', 'INT', 'SUSP', 'IN PLAY', 'IN PROGRESS', 'HALF TIME', 'مباشر', 'جارية']);
const waitingStatuses = new Set(['FIXTURE', 'NS', 'TBD', 'NOT STARTED', 'SCHEDULED']);
const unavailableStatuses = new Set(['PST', 'POSTPONED', 'CANC', 'CANCELLED', 'CANCELED', 'ABD', 'ABANDONED', 'AWD', 'WO']);
export const DEFAULT_STREAM_OPENS_BEFORE_MINUTES = 30;

export function nextMoroccoMidnight(reference = Date.now()) {
  const parts = value => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Casablanca', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(value)).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  const current = parts(reference);
  const local = Date.UTC(current.year, current.month - 1, current.day + 1);
  const seen = parts(local);
  const seenUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
  return local - (seenUtc - local);
}

export function matchListCacheControl(now = Date.now()) {
  const remaining = Math.max(0, Math.floor((nextMoroccoMidnight(now) - now) / 1000));
  const shared = Math.min(30, remaining);
  return `public, max-age=${Math.min(15, remaining)}, s-maxage=${shared}, stale-while-revalidate=${Math.min(120, Math.max(0, remaining - shared))}`;
}

export function sourceMatchState(payload = {}) {
  const raw = payload.status || payload.state || payload.matchStatus || '';
  const status = String(typeof raw === 'object' ? raw.short || raw.long || '' : raw)
    .trim().toUpperCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (endedStatuses.has(status)) return 'ended';
  if (liveStatuses.has(status)) return 'live';
  if (unavailableStatuses.has(status)) return 'unavailable';
  if (waitingStatuses.has(status)) return 'upcoming';
  if (payload.isLive === true) return 'live';
  if (payload.isFinished === true) return 'ended';
  return 'unknown';
}

export function matchPlaybackState(row, { now = Date.now(), opensBeforeMinutes = DEFAULT_STREAM_OPENS_BEFORE_MINUTES } = {}) {
  const payload = row.payload || row;
  const state = sourceMatchState(payload);
  if (state === 'ended' || state === 'live') return state;
  if (state === 'unavailable') return 'upcoming';
  const kickoff = Date.parse(row.kickoff_time || payload.scheduledAt || '');
  if (!Number.isFinite(kickoff)) return 'upcoming';
  // Time can open the preparation window, but only the provider can end a match.
  return now >= kickoff - Math.max(0, opensBeforeMinutes) * 60_000 ? 'live' : 'upcoming';
}

export function frontendMatchState(match, diffMinutes) {
  const state = sourceMatchState(match);
  if (state === 'live' || state === 'ended') return state;
  if (state === 'unavailable') return 'upcoming';
  if (match.playbackState === 'ended') return 'ended';
  // A cached "upcoming" state must not keep the preparation window closed.
  if (Number.isFinite(diffMinutes)) {
    return diffMinutes <= DEFAULT_STREAM_OPENS_BEFORE_MINUTES ? 'live' : 'upcoming';
  }
  return match.playbackState === 'live' ? 'live' : 'upcoming';
}

export function matchObservationTime(match = {}) {
  return Date.parse(match.sourceCheckedAt || match.payload?.sourceCheckedAt || match.updated_at
    || match.snapshotGeneratedAt || '') || 0;
}

export function matchDisplayState(match = {}, now = Date.now()) {
  const state = sourceMatchState(match);
  if (state === 'ended' || state === 'unavailable') return state;
  const observed = matchObservationTime(match);
  const stale = match.awaitingSourceConfirmation === true || match.snapshotStale === true
    || (observed > 0 && now - observed > 10 * 60_000);
  if (state === 'live') return stale ? 'pending' : 'live';
  const kickoff = Date.parse(match.scheduledAt || match.kickoff_time || '');
  return Number.isFinite(kickoff) && kickoff <= now ? 'pending' : 'upcoming';
}

export function matchPriorityGroup(match = {}, now = Date.now()) {
  const payload = { ...match, ...match.payload };
  const state = sourceMatchState(payload);
  if (state === 'ended') return 5;
  if (state === 'unavailable') return 4;
  if (state === 'live' && matchDisplayState(payload, now) === 'live') return 0;
  const kickoff = Date.parse(match.scheduledAt || match.kickoff_time || payload.scheduledAt || '');
  if (!Number.isFinite(kickoff) || kickoff <= now) return 3;
  return kickoff <= now + 60 * 60_000 ? 1 : 2;
}

export function compareMatchPriority(a, b, now = Date.now()) {
  const group = matchPriorityGroup(a, now), otherGroup = matchPriorityGroup(b, now);
  if (group !== otherGroup) return group - otherGroup;
  const start = match => {
    const value = Date.parse(match.scheduledAt || match.kickoff_time || match.payload?.scheduledAt || '');
    return Number.isFinite(value) ? value : Infinity;
  };
  const first = start(a), second = start(b);
  if (first !== second) {
    if (!Number.isFinite(first)) return 1;
    if (!Number.isFinite(second)) return -1;
    return (group === 3 || group === 5 ? -1 : 1) * (first - second);
  }
  const key = match => String(match.matchId || match.match_id || match.id
    || [match.homeTeam?.name || match.home_team, match.awayTeam?.name || match.away_team].join('|'));
  const left = key(a), right = key(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

export function preferMatchUpdate(current, next) {
  if (!current) return next;
  // A delayed source replica must not reopen an already confirmed final.
  if (sourceMatchState(current) === 'ended' && !['ended', 'unavailable'].includes(sourceMatchState(next))) return current;
  const previousAt = matchObservationTime(current), nextAt = matchObservationTime(next);
  if (previousAt && nextAt && previousAt !== nextAt) return nextAt > previousAt ? next : current;
  const previousEnded = sourceMatchState(current) === 'ended', nextEnded = sourceMatchState(next) === 'ended';
  if (previousEnded !== nextEnded) return nextEnded ? next : current;
  return next;
}
