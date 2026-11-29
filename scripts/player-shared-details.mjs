import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const resources = { lineups: 'lineups', statistics: 'stats', events: 'events' };
const terminal = new Set(['FT', 'AET', 'PEN', 'CANC', 'PST', 'ABD', 'AWD', 'WO']);
export function createSharedDetails({ origin, publicKey, cacheDir, fetchImpl = fetch, now = Date.now, dailyLimit = 24, timeBudgetMs = 25000 }) {
  if (origin !== 'https://api.korascoreai.com' || !publicKey) throw Error('Invalid shared details configuration');
  const filename = join(cacheDir, 'app-shared-details.json');
  const deadline = now() + (Number.isFinite(timeBudgetMs) ? Math.max(0, Math.min(25000, timeBudgetMs)) : 0);
  const limit = Number.isFinite(dailyLimit) ? Math.max(0, Math.min(24, Math.trunc(dailyLimit))) : 0;
  let state, pending;
  const metrics = { detailHttpRequests: 0, detailCacheReads: 0, detailErrors: 0, detailBudgetRemaining: null, quotaAuthority: 'shared-application' };
  const save = async () => {
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const temporary = filename + '.' + randomUUID() + '.tmp';
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 }); await rename(temporary, filename);
  };
  const load = async () => {
    if (!state) {
      try {
        const bytes = await readFile(filename);
        if (bytes.length > 4 * 1024 * 1024) throw Error('Detail cache exceeds size limit');
        const saved = JSON.parse(bytes.toString('utf8'));
        if (saved.version !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(saved.day) || !Number.isSafeInteger(saved.attempts)
          || saved.attempts < 0 || saved.attempts > 24 || !saved.records || typeof saved.records !== 'object'
          || Array.isArray(saved.records) || Object.keys(saved.records).length > 256) throw Error('Invalid shared detail cache');
        state = saved;
      } catch (error) { if (error.code !== 'ENOENT') throw error; state = { version: 1, day: '', attempts: 0, records: {} }; }
    }
    const day = new Date(now()).toISOString().slice(0, 10);
    if (state.day !== day) { state.day = day; state.attempts = 0; state.blockedUntil = 0; }
    state.records = Object.fromEntries(Object.entries(state.records).filter(([, record]) =>
      Number.isFinite(record.checkedAt) && now() - record.checkedAt >= 0 && now() - record.checkedAt < 48 * 3600000));
    metrics.detailBudgetRemaining = Math.max(0, limit - state.attempts);
  };
  function validRows(field, rows, ids) {
    if (!Array.isArray(rows) || rows.length > (field === 'events' ? 200 : 2)) return false;
    return rows.every(row => row && typeof row === 'object' && ids.includes(Number(row.team?.id))
      && (field !== 'lineups' || Array.isArray(row.startXI) && row.startXI.length <= 11
        && Array.isArray(row.substitutes) && row.substitutes.length <= 30)
      && (field !== 'statistics' || Array.isArray(row.statistics) && row.statistics.length <= 60));
  }
  async function enrich(row) {
    await load();
    const id = row.fixture?.id, kickoff = Date.parse(row.fixture?.date || '');
    const ids = [Number(row.teams?.home?.id), Number(row.teams?.away?.id)];
    if (!Number.isSafeInteger(id) || !ids.every(value => Number.isSafeInteger(value) && value > 0) || ids[0] === ids[1]
      || !Number.isFinite(kickoff)) return row;
    const identity = JSON.stringify([id, kickoff, ...ids]), result = structuredClone(row);
    const eligible = !terminal.has(row.fixture.status?.short) && now() >= kickoff - 30 * 60000 && now() < kickoff + 3 * 3600000;
    for (const [field, resource] of Object.entries(resources)) {
      const key = id + ':' + field;
      let saved = state.records[key];
      if (saved?.identity !== identity || saved && !validRows(field, saved.rows, ids)) saved = undefined;
      if (Array.isArray(result[field]) && result[field].length && validRows(field, result[field], ids)) continue;
      if (saved?.rows?.length) { result[field] = structuredClone(saved.rows); metrics.detailCacheReads++; }
      if (!eligible || saved?.nextAt > now() || state.blockedUntil > now() || state.attempts >= limit || now() >= deadline) continue;
      // Persist the attempt before HTTP; restarts and failed calls cannot bypass the website cap.
      state.attempts++; metrics.detailHttpRequests++; metrics.detailBudgetRemaining = Math.max(0, limit - state.attempts);
      await save();
      const at = now();
      try {
        const response = await fetchImpl(origin + '/functions/v1/sports', { method: 'POST', redirect: 'error',
          headers: { apikey: publicKey, Authorization: `Bearer ${publicKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ resource, params: { fixture: id } }),
          signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - now()))) });
        if (!response.ok) {
          await response.body?.cancel();
          if ([403, 429].includes(response.status)) state.blockedUntil = now() + 15 * 60000;
          throw Error('Shared fixture details unavailable');
        }
        const chunks = []; let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length; if (size > 512 * 1024) throw Error('Detail response exceeds size limit'); chunks.push(chunk);
        }
        const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!validRows(field, rows, ids)) throw Error('Fixture detail identity mismatch');
        const retained = rows.length ? rows : saved?.rows || [];
        state.records[key] = { identity, rows: retained, checkedAt: at,
          nextAt: at + (field === 'lineups' && rows.length ? 6 * 3600000 : 15 * 60000) };
        if (retained.length) result[field] = structuredClone(retained);
      } catch {
        metrics.detailErrors++;
        state.records[key] = { identity, rows: saved?.rows || [], checkedAt: saved?.checkedAt || at, nextAt: now() + 15 * 60000 };
      }
      await save();
    }
    return result;
  }
  function catalogRows(value) {
    if (!Array.isArray(value) || value.length > 1000) throw Error('Invalid shared fixture catalog');
    const text = (value, length = 160) => typeof value === 'string' ? value.slice(0, length) : '';
    return value.filter(row => Number.isSafeInteger(row?.fixture?.id) && row.fixture.id > 0
      && Number.isFinite(Date.parse(row.fixture.date)) && Number.isSafeInteger(row.teams?.home?.id)
      && Number.isSafeInteger(row.teams?.away?.id) && row.teams.home.id > 0 && row.teams.away.id > 0
      && (!row.source || row.source === 'api-football')).map(row => ({
      fixture: { id: row.fixture.id, date: row.fixture.date,
        status: { short: text(row.fixture.status?.short, 16), elapsed: row.fixture.status?.elapsed ?? null, extra: row.fixture.status?.extra ?? null },
        referee: text(row.fixture.referee), venue: { name: text(row.fixture.venue?.name), city: text(row.fixture.venue?.city) } },
      teams: Object.fromEntries(['home', 'away'].map(side => [side, { id: row.teams[side].id,
        name: text(row.teams[side].name), logo: text(row.teams[side].logo, 1024) }])),
      league: { id: row.league?.id, name: text(row.league?.name), country: text(row.league?.country), season: row.league?.season },
      goals: { home: row.goals?.home ?? null, away: row.goals?.away ?? null },
    }));
  }
  async function catalog(date, cachedOnly = false) {
    await load();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Invalid catalog date');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());
    if (Math.abs(Date.parse(date) - Date.parse(today)) > 86400000) return null;
    const key = 'catalog:' + date, saved = state.records[key];
    const retained = saved?.identity === date && saved.rows ? { checkedAt: saved.checkedAt, fixtures: catalogRows(saved.rows) } : null;
    if (cachedOnly || saved?.nextAt > now() || state.blockedUntil > now() || state.attempts >= limit || now() >= deadline) return retained;
    state.attempts++; metrics.detailHttpRequests++; metrics.detailBudgetRemaining = Math.max(0, limit - state.attempts);
    await save();
    try {
      const response = await fetchImpl(origin + '/functions/v1/sports', { method: 'POST', redirect: 'error',
        headers: { apikey: publicKey, Authorization: `Bearer ${publicKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ resource: 'fixtures', params: { date, timezone: 'Africa/Casablanca' } }),
        signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - now()))) });
      if (!response.ok) {
        await response.body?.cancel();
        if ([403, 429].includes(response.status)) state.blockedUntil = now() + 15 * 60000;
        throw Error('Shared fixture catalog unavailable');
      }
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength; if (size > 8 * 1024 * 1024) throw Error('Catalog response exceeds size limit'); chunks.push(chunk);
      }
      const rows = catalogRows(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      state.records[key] = { identity: date, rows, checkedAt: now(), nextAt: now() + 6 * 3600000 };
    } catch {
      metrics.detailErrors++;
      state.records[key] = { identity: date, rows: retained?.fixtures || [], checkedAt: retained?.checkedAt || now(), nextAt: now() + 15 * 60000 };
    }
    await save();
    return { checkedAt: state.records[key].checkedAt, fixtures: structuredClone(state.records[key].rows) };
  }
  const serialize = task => {
    const work = (pending || Promise.resolve()).then(task);
    pending = work.catch(() => {}); return work;
  };
  return {
    enrich: row => serialize(() => enrich(row)),
    catalog: date => serialize(() => catalog(date)),
    cachedCatalog: date => serialize(() => catalog(date, true)),
    metrics: () => ({ ...metrics }),
  };
}
