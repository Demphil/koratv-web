import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchHtml, koooraTodayUrl, parseKoooraMatches, enrichKoooraRowsWithScheduleChannels,
  parseEnglishSourceTeamNames, attachEnglishSourceNames } from '../secure-streaming/scripts/sync-matches-from-source.js';
import { publicMetadataRow } from '../site-data/public-snapshot.mjs';
import { sourceMatchState } from '../shared/match-lifecycle.mjs';

function moroccoDateKey(offsetDays = 0, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  const date = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export async function writeKoooraSnapshot(rows, {
  outputPath = resolve(process.env.SITE_MATCHES_SNAPSHOT_FILE || 'site-data/generated/matches.json'), now = Date.now
} = {}) {
  const checkedAt = new Date(now()).toISOString();
  const matches = rows.map(row => publicMetadataRow({ ...row, payload: { ...row.payload, sourceCheckedAt: checkedAt,
    ...(sourceMatchState(row.payload) === 'ended' ? { finishConfirmedAt: checkedAt } : { finishConfirmedAt: '' }) } }))
    .filter(row => row.source === 'kooora' && row.active);
  if (!matches.length) throw new Error('Kooora returned no active matches; the previous published feed is preserved.');
  const at = now(), today = moroccoDateKey(0, new Date(at)), tomorrow = moroccoDateKey(1, new Date(at));
  let retained = 0, preservedFinals = 0;
  try {
    const bytes = await readFile(outputPath);
    const previous = bytes.length <= 4 * 1024 * 1024 ? JSON.parse(bytes.toString('utf8')) : null;
    const age = at - Date.parse(previous?.generatedAt || '');
    if (previous?.version === 1 && Array.isArray(previous.matches) && previous.matches.length <= 5000 && age >= 0 && age <= 48 * 3600000) {
      const prior = new Map(previous.matches.map(row => [row.match_id, row]));
      for (let index = 0; index < matches.length; index++) {
        const row = matches[index], old = prior.get(row.match_id);
        if (old && sourceMatchState(old.payload) === 'ended' && !['ended', 'unavailable'].includes(sourceMatchState(row.payload))) {
          matches[index] = publicMetadataRow({ ...row, payload: { ...row.payload, ...old.payload } });
          preservedFinals++;
        }
      }
      for (const row of matches) for (const side of ['home', 'away']) {
        const old = prior.get(row.match_id)?.payload;
        if (!row.payload[`${side}TeamEnglish`] && old?.[`${side}TeamEnglish`]
          && row.payload[`${side}SourceTeamId`] && row.payload[`${side}SourceTeamId`] === old[`${side}SourceTeamId`]) {
          row.payload[`${side}TeamEnglish`] = old[`${side}TeamEnglish`];
          if (old[`${side}TeamEnglishAliases`]) row.payload[`${side}TeamEnglishAliases`] = old[`${side}TeamEnglishAliases`];
        }
      }
      const seen = new Set(rows.filter(row => row.source === 'kooora').map(row => row.match_id));
      for (const input of previous.matches) {
        const kickoff = Date.parse(input.kickoff_time);
        if (!Number.isFinite(kickoff) || seen.has(input.match_id)) continue;
        const date = moroccoDateKey(0, new Date(kickoff));
        const crossingMidnight = sourceMatchState(input.payload) === 'live' && at - kickoff >= 0 && at - kickoff < 4 * 3600000;
        if (date !== today && date !== tomorrow && !crossingMidnight) continue;
        const row = publicMetadataRow(input);
        if (row.source !== 'kooora' || !row.active) continue;
        matches.push(row); seen.add(row.match_id); retained++;
      }
    }
  } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  if (matches.length > 5000) throw new Error('Kooora feed exceeds the match limit.');
  const body = JSON.stringify({ version: 1, generatedAt: new Date(at).toISOString(), matches });
  if (Buffer.byteLength(body) > 4 * 1024 * 1024) throw new Error('Kooora feed exceeds the public snapshot size limit.');
  await mkdir(dirname(outputPath), { recursive: true });
  const temporary = `${outputPath}.${process.pid}.tmp`;
  await writeFile(temporary, body, { mode: 0o644 });
  await rename(temporary, outputPath);
  return { count: matches.length, retained, preservedFinals, outputPath };
}

export async function collectKoooraPublicFeed({
  fetch = fetchHtml,
  parse = parseKoooraMatches,
  enrich = enrichKoooraRowsWithScheduleChannels,
  enrichNames = async (rows, { dates, today }) => {
    const teams = new Map();
    for (const date of dates) {
      const path = date < today ? `/en/results/${date}` : date > today ? `/en/fixtures/${date}` : '/en/live-scores';
      try {
        for (const [id, names] of parseEnglishSourceTeamNames(await fetch('https://www.goal.com' + path))) teams.set(id, names);
      } catch { console.warn(JSON.stringify({ event: 'kooora_bilingual_date_unavailable', date })); }
    }
    return attachEnglishSourceNames(rows, teams);
  },
  write = writeKoooraSnapshot,
  writeCatalog = rows => writeKoooraSnapshot(rows, { outputPath: resolve('site-data/generated/catalog.json') }),
  loadImports = loadOperatorImportIds,
  now = new Date()
} = {}) {
  const dates = [-1, 0, 1].map(offset => moroccoDateKey(offset, now));
  const rows = [], catalog = [];
  for (const date of dates) {
    const html = await fetch(koooraTodayUrl(date));
    rows.push(...parse(html, { expectedDate: date }));
    catalog.push(...parse(html, { expectedDate: date, includeAll: true }));
  }
  if (!rows.length) throw new Error('Kooora returned no matches for today or tomorrow.');
  const imported = new Set(await loadImports());
  const seen = new Set(rows.map(row => row.match_id));
  for (const row of catalog) if (imported.has(row.match_id) && !seen.has(row.match_id)) {
    rows.push(row); seen.add(row.match_id);
  }
  await enrich(rows);
  let enrichedRows = rows;
  try { enrichedRows = await enrichNames(rows, { dates, today: moroccoDateKey(0, now) }); }
  catch { console.warn(JSON.stringify({ event: 'kooora_bilingual_names_unavailable' })); }
  const enriched = new Map(enrichedRows.map(row => [row.match_id, row]));
  await writeCatalog(catalog.map(row => enriched.get(row.match_id) || row));
  const result = await write(enrichedRows);
  console.log(JSON.stringify({ event: 'kooora_public_feed_written', dates, matches: result.count, retained: result.retained || 0 }));
  return result;
}

export async function loadOperatorImportIds({ fetchImpl = globalThis.fetch } = {}) {
  try {
    const response = await fetchImpl('https://aws-stream.koratv.click/api/broadcast-control?view=selection', {
      signal: AbortSignal.timeout(5000), redirect: 'error', headers: { Accept: 'application/json' }
    });
    if (!response.ok) { await response.body?.cancel(); throw Error('unavailable'); }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length; if (size > 512000) throw Error('oversized'); chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.version !== 1 || !Array.isArray(body.importedMatches) || body.importedMatches.length > 500
      || body.importedMatches.some(id => typeof id !== 'string' || !id.startsWith('kooora_') || id.length > 200)) throw Error('invalid');
    return body.importedMatches;
  } catch {
    console.warn(JSON.stringify({ event: 'operator_import_list_unavailable', action: 'preserve_previous_feed' }));
    return [];
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  collectKoooraPublicFeed().catch(error => {
    console.error(`[kooora-public-feed] ${error.message}`);
    process.exitCode = 1;
  });
}

