import test from 'node:test';
import assert from 'node:assert/strict';
import { publicMetadataRow } from './public-snapshot.mjs';

test('public schedule exposes bounded source team aliases for automatic supplier discovery', () => {
  const row = publicMetadataRow({ source: 'kooora', active: true, home_team: 'استراليا الناشئين', away_team: 'السنغال الناشئين',
    payload: { homeTeamEnglish: 'Australia U17', awayTeamEnglish: 'Senegal U17', homeTeamEnglishAliases: ['Australia U17', 'Australia Under 17'],
      providerPassword: 'never-public' }, aliases: { home: ['private-alias-must-not-leak'] } });
  assert.deepEqual(row.aliases, { home: ['Australia U17', 'Australia Under 17'], away: ['Senegal U17'] });
  assert.doesNotMatch(JSON.stringify(row), /never-public|private-alias-must-not-leak|providerPassword/);
  assert.equal(publicMetadataRow({ payload: {} }).aliases, undefined);
  const bounded = publicMetadataRow({ payload: { homeTeamEnglishAliases: Array.from({ length: 30 }, (_, index) => 'Name ' + index) } });
  assert.equal(bounded.aliases.home.length, 8);
});
