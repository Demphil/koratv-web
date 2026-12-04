import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collectKoooraPublicFeed as collect, writeKoooraSnapshot, loadOperatorImportIds } from './collect-kooora-public-feed.mjs';
const collectKoooraPublicFeed = options => collect({ loadImports: async () => [], writeCatalog: async () => {}, ...options });

test('the full Kooora catalog is published separately and only explicit imports enter the normal feed', async () => {
  const extra = { ...row, match_id: 'kooora_extra', league: 'Turkish Super Lig' };
  let catalogRows, publishedRows;
  await collectKoooraPublicFeed({ now: new Date('2026-11-16T12:00:00Z'), fetch: async () => '',
    parse: (_html, options) => options.includeAll ? [row, extra] : [row],
    loadImports: async () => ['kooora_extra'], enrich: async () => {}, enrichNames: async rows => rows,
    writeCatalog: async rows => { catalogRows = rows; }, write: async rows => { publishedRows = rows; return { count: rows.length }; }
  });
  assert.equal(catalogRows.filter(item => item.match_id === extra.match_id).length, 3);
  assert.equal(publishedRows.filter(item => item.match_id === extra.match_id).length, 1);
  assert.deepEqual(await loadOperatorImportIds({ fetchImpl: async () => new Response(JSON.stringify({ version: 1, importedMatches: ['kooora_extra'] })) }), ['kooora_extra']);
  assert.deepEqual(await loadOperatorImportIds({ fetchImpl: async () => new Response(JSON.stringify({ version: 1, importedMatches: ['https://private.example'] })) }), []);
});

const row = {
  id: 'kooora-1', match_id: 'kooora-1', source: 'kooora', active: true,
  home_team: 'الفريق الأول', away_team: 'الفريق الثاني', league: 'الدوري الإنجليزي الممتاز',
  kickoff_time: '2026-11-16T20:00:00Z', channel: 'beIN SPORTS 1',
  payload: { score: '1 - 0', status: 'LIVE', isLive: true, liveMinute: 42,
    homeLogo: 'https://cdn.example/home.png', channels: ['beIN SPORTS 1'],
    providerPassword: 'never-public', providerUrl: 'https://secret.example/stream.m3u8' },
  providerToken: 'never-public'
};

test('scheduled publication preserves feed history instead of force-replacing its branch', async () => {
  const workflow = await readFile(new URL('../.github/workflows/collect-kooora-feed.yml', import.meta.url), 'utf8');
  assert.match(workflow, /cron: "2,7,12,17,22,27,32,37,42,47,52,57 \* \* \* \*"/);
  assert.match(workflow, /push:\s+branches: \[main\]/);
  const worker = await readFile(new URL('./collect-kooora-feed-worker.mjs', import.meta.url), 'utf8');
  assert.match(worker, /'checkout', '--detach', 'FETCH_HEAD'/);
  assert.match(worker, /'push', 'origin', 'HEAD:public-match-feed'/);
  assert.match(workflow, /collect-kooora-feed-worker\.mjs/);
  assert.doesNotMatch(workflow, /--orphan|push --force|git clean/);
});

test('collector reads yesterday, today and tomorrow so a live match can cross midnight', async () => {
  const calls = [];
  const result = await collectKoooraPublicFeed({
    now: new Date('2026-11-16T12:00:00Z'),
    fetch: async url => { calls.push(url); return '<html>kooora</html>'; },
    parse: (html, options) => {
      assert.equal(html, '<html>kooora</html>');
      return [{ ...structuredClone(row), expectedDate: options.expectedDate }];
    },
    enrich: async rows => { rows[0].payload.channels.push('beIN SPORTS 2'); },
    enrichNames: async rows => rows,
    write: async rows => ({ count: rows.length })
  });

  assert.equal(calls.length, 3);
  assert.equal(result.count, 3);
});

test('collector keeps bilingual team identities and confirms only explicitly finished source rows', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kooora-confirmation-'));
  const outputPath = join(directory, 'matches.json'), at = Date.parse('2026-11-16T21:00:00Z');
  try {
    const input = { ...structuredClone(row), payload: { ...row.payload, homeSourceTeamId: 'stable-home',
      homeTeamEnglish: 'Home Club', homeTeamEnglishAliases: ['Home Club', 'Home FC'] } };
    await writeKoooraSnapshot([input], { outputPath, now: () => at });
    let body = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(body.matches[0].payload.homeSourceTeamId, 'stable-home');
    assert.deepEqual(body.matches[0].payload.homeTeamEnglishAliases, ['Home Club', 'Home FC']);
    assert.equal(body.matches[0].payload.finishConfirmedAt, '');
    input.payload = { ...input.payload, status: 'RESULT', isLive: false, isFinished: true };
    await writeKoooraSnapshot([input], { outputPath, now: () => at + 120000 });
    body = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(body.matches[0].payload.finishConfirmedAt, new Date(at + 120000).toISOString());
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('bilingual lookup follows the source result and fixture calendars for yesterday and tomorrow', async () => {
  const calls = [];
  const result = await collectKoooraPublicFeed({ now: new Date('2026-11-29T12:00:00Z'),
    fetch: async url => {
      calls.push(url);
      return url.includes('goal.com') ? '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps: {
        content: { liveScores: [{ matches: [{ teamA: { id: 'source-home', name: 'English Home' }, teamB: { id: 'source-away', name: 'English Away' } }] }] }
      } } }) + '</script>' : '<html>kooora</html>';
    }, parse: () => [{ ...row, payload: { ...row.payload, homeSourceTeamId: 'source-home', awaySourceTeamId: 'source-away' } }],
    enrich: async () => {}, write: async rows => {
      assert.ok(rows.every(row => row.payload.homeTeamEnglish === 'English Home' && row.payload.awayTeamEnglish === 'English Away'));
      return { count: rows.length };
    } });
  assert.equal(result.count, 3);
  assert.ok(calls.includes('https://www.goal.com/en/results/2026-11-28'));
  assert.ok(calls.includes('https://www.goal.com/en/fixtures/2026-11-30'));
});

test('a partial day response preserves missing current-day cards while fresh results replace old ones', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kooora-pages-feed-'));
  const outputPath = join(directory, 'matches.json'), at = Date.parse('2026-11-16T21:00:00Z');
  try {
    const live = { ...structuredClone(row), updated_at: new Date(at - 600000).toISOString() };
    const ended = { ...structuredClone(row), id: 'kooora-2', match_id: 'kooora-2', payload: { status: 'RESULT', score: '2 - 0' } };
    const future = { ...structuredClone(row), id: 'kooora-3', match_id: 'kooora-3', kickoff_time: '2026-11-17T20:00:00Z', payload: { status: 'FIXTURE' } };
    await writeKoooraSnapshot([live, ended, future], { outputPath, now: () => at - 60000 });
    const updated = { ...live, payload: { ...live.payload, status: 'RESULT', isLive: false, isFinished: true, score: '3 - 1' } };
    const result = await writeKoooraSnapshot([updated], { outputPath, now: () => at });
    const data = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(data.matches.length, 3); assert.equal(result.retained, 2);
    assert.equal(data.matches.find(item => item.match_id === live.match_id).payload.status, 'RESULT');
    assert.equal(data.matches.filter(item => item.match_id === live.match_id).length, 1);
    assert.doesNotMatch(JSON.stringify(data), /never-public|providerUrl/);
    await writeKoooraSnapshot([updated, { ...ended, active: false }], { outputPath, now: () => at + 60000 });
    const cancelled = JSON.parse(await readFile(outputPath, 'utf8'));
    assert.equal(cancelled.matches.length, 2);
    assert.equal(cancelled.matches.some(item => item.match_id === ended.match_id), false);
  } finally { assert.ok(directory.startsWith(join(tmpdir(), 'kooora-pages-feed-'))); await rm(directory, { recursive: true, force: true }); }
});

test('a confirmed source final cannot regress to live in the next public snapshot', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kooora-final-'));
  const outputPath = join(directory, 'matches.json'), at = Date.parse('2026-11-16T21:00:00Z');
  const final = { ...structuredClone(row), payload: { ...row.payload, status: 'RESULT', isLive: false, isFinished: true, score: '2 - 1' } };
  await writeKoooraSnapshot([final], { outputPath, now: () => at });
  const result = await writeKoooraSnapshot([{ ...final, payload: { ...final.payload, status: 'LIVE', isLive: true, isFinished: false, score: '1 - 1' } }], { outputPath, now: () => at + 60000 });
  const current = JSON.parse(await readFile(outputPath, 'utf8')).matches[0];
  assert.equal(result.preservedFinals, 1); assert.equal(current.payload.status, 'RESULT');
  assert.equal(current.payload.score, '2 - 1'); assert.equal(current.payload.isLive, false);
  assert.equal(current.payload.finishConfirmedAt, new Date(at).toISOString());
  assert.equal(current.payload.sourceCheckedAt, new Date(at).toISOString());
});

test('snapshot allowlist omits provider credentials and refuses to replace good data with an empty feed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kooora-pages-feed-'));
  const outputPath = join(directory, 'matches.json');
  try {
    await writeFile(outputPath, 'previous-good-feed');
    await assert.rejects(writeKoooraSnapshot([], { outputPath }), /no active matches/);
    assert.equal(await readFile(outputPath, 'utf8'), 'previous-good-feed');

    await writeKoooraSnapshot([row], { outputPath, now: () => Date.parse('2026-11-16T12:00:00Z') });
    const text = await readFile(outputPath, 'utf8');
    const snapshot = JSON.parse(text);
    assert.equal(snapshot.matches.length, 1);
    assert.equal(snapshot.matches[0].channel, 'beIN SPORTS 1');
    assert.deepEqual(snapshot.matches[0].payload.channels, ['beIN SPORTS 1']);
    assert.doesNotMatch(text, /never-public|providerUrl|secret\.example/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

