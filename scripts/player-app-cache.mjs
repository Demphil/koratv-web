import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSharedDetails } from './player-shared-details.mjs';

export function createAppCacheClient({ origin, publicKey, cacheDir, now = Date.now, fetchImpl = fetch, withDetails = false, detailDailyLimit = 24 }) {
  if (origin !== 'https://api.korascoreai.com' || !publicKey) throw new Error('Invalid shared app cache configuration');
  const filename = join(cacheDir, 'app-viewer-cache.json');
  let memory, pending, failedUntil = 0, lastError;
  const maxBytes = 8 * 1024 * 1024;
  const metrics = { cacheReads: 0, httpRequests: 0, providerRequests: 0 };
  const details = withDetails ? createSharedDetails({ origin, publicKey, cacheDir, now, fetchImpl, dailyLimit: detailDailyLimit }) : null;
  async function readMemory() {
    if (!memory) {
      try {
        const bytes = await readFile(filename);
        if (bytes.length > maxBytes) throw new Error('Shared cache exceeds size limit');
        memory = JSON.parse(bytes.toString('utf8'));
        if (!Number.isFinite(memory.readAt) || !Array.isArray(memory.rows) || memory.rows.length > 1000) throw new Error('Invalid shared app cache');
      }
      catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    }
    return memory;
  }
  async function load() {
    await readMemory();
    if (memory && now() - memory.readAt >= 0 && now() - memory.readAt < 10 * 60000) { metrics.cacheReads++; return memory.rows; }
    if (failedUntil > now()) throw lastError;
    metrics.httpRequests++;
    const response = await fetchImpl(origin + '/functions/v1/sports', { method: 'POST', redirect: 'error',
      headers: { apikey: publicKey, Authorization: `Bearer ${publicKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resource: 'liveFixtures', params: {} }), signal: AbortSignal.timeout(8000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Shared app cache unavailable'); }
    const chunks = []; let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error('Shared cache exceeds size limit');
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!Array.isArray(body) || body.length > 1000) throw new Error('Invalid shared app cache');
    const rows = body.filter(row => Number.isSafeInteger(row?.fixture?.id) && row.fixture.id > 0
      && (!row.source || row.source === 'api-football') && row.teams?.home?.id && row.teams?.away?.id);
    memory = { readAt: now(), rows };
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const temporary = filename + '.' + randomUUID() + '.tmp';
    await writeFile(temporary, JSON.stringify(memory), { mode: 0o600 });
    await rename(temporary, filename);
    return rows;
  }
  return {
    mode: withDetails ? 'app-shared-details' : 'app-cache-only',
    async cachedFixtures(date) {
      await readMemory();
      if (!memory || now() - memory.readAt < 0 || now() - memory.readAt >= 10 * 60000) return null;
      return { checkedAt: memory.readAt, fixtures: structuredClone(memory.rows.filter(row => row.fixture?.date?.slice(0, 10) === date)) };
    },
    async request(path, params) {
      if (path !== '/fixtures' || Object.keys(params).some(key => !['id', 'date', 'timezone'].includes(key))) throw new Error('Cache-only request denied');
      if (pending) await pending;
      else {
        pending = load().catch(error => { lastError = error; failedUntil = now() + 15 * 60000; throw error; });
        try { await pending; } finally { pending = null; }
      }
      const rows = memory?.rows || [];
      if (params.id) {
        const matches = structuredClone(rows.filter(row => row.fixture.id === Number(params.id)));
        if (details) for (let index = 0; index < matches.length; index++) matches[index] = await details.enrich(matches[index]);
        return matches;
      }
      if (params.date) return structuredClone(rows.filter(row => new Date(row.fixture.date).toISOString().slice(0, 10) === params.date));
      throw new Error('A bounded fixture selector is required');
    },
    quota: () => ({ ...metrics, ...(details ? { providerRequests: null, ...details.metrics() } : {}) }),
  };
}
