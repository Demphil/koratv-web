const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('cheerio');
const { prerenderHomepage, dateKey } = require('./prerender-match-list.cjs');
const { nextMoroccoMidnight } = require('../shared/match-lifecycle.mjs');

const markup = '<!doctype html><html><head><title>koratv</title></head><body><div id="featured-matches"><div id="loading">Loading</div></div><div id="today-matches"></div><div id="tomorrow-matches" style="display:none"></div><script type="module" src="/assets/js/matches.js"></script></body></html>';
const fixture = {
  home_team: 'مصر', away_team: 'جنوب أفريقيا', kickoff_time: '2026-10-05T18:00:00Z',
  league: 'مباراة ودية', channel: 'On Sport Plus', payload: { status: 'NS' }
};

test('initial HTML includes real visible match facts and crawlable links without JavaScript', () => {
  const html = prerenderHomepage(markup, [fixture], () => 'fixture-1', new Date('2026-10-05T10:00:00Z'));
  const $ = load(html);
  assert.match($('#featured-matches').text(), /مصر/);
  assert.doesNotMatch($('#featured-matches').text(), /On Sport Plus|القناة الناقلة/);
  assert.equal($('#today-matches a').attr('href'), '/match/fixture-1/');
  assert.equal($('#today-matches a').text(), 'نتيجة المباراة وإحصائياتها');
  assert.equal($('#loading').length, 0);
  assert.equal($('script[type=module]').attr('src'), '/assets/js/matches.js');
  assert.equal($('#featured-matches').attr('data-prerendered-day'), '2026-10-05');
});

test('prerendering filters calendar days in Morocco, including midnight and DST', () => {
  assert.equal(dateKey('2026-10-05T12:00:00Z'), '2026-10-05');
  for (const now of ['2026-10-04T22:59:59Z', '2026-03-22T22:30:00Z']) {
    const midnight = nextMoroccoMidnight(new Date(now).getTime());
    assert.notEqual(dateKey(midnight - 1), dateKey(midnight));
    const next = { ...fixture, kickoff_time: new Date(midnight + 1000).toISOString() };
    const html = prerenderHomepage(markup, [next], () => 'next', new Date(now));
    assert.equal(load(html)('#tomorrow-matches a').length, 1);
    assert.equal(load(html)('#today-matches a').length, 0);
    const rolled = prerenderHomepage(markup, [next], () => 'next', new Date(midnight + 1000));
    assert.equal(load(rolled)('#today-matches a').length, 1);
  }
});

test('no stale live label, guessed ending, HTML injection, or private payload is rendered', () => {
  const row = { ...fixture, home_team: '<script>alert(1)</script>', channel: '<img onerror="x">',
    payload: { status: '2H', isFinished: true, score: '2 - 0', providerUrl: 'SECRET_PROVIDER_URL' } };
  const html = prerenderHomepage(markup, [row], () => 'safe', new Date('2026-10-05T10:00:00Z'));
  assert.doesNotMatch(html, /SECRET_PROVIDER_URL|النتيجة النهائية/);
  const $ = load(html);
  assert.equal($('script:not([type="module"]):not([type="application/json"])').length, 0);
  const bootstrap = JSON.parse($('#public-match-bootstrap').text());
  assert.equal(bootstrap.matches[0].home_team, row.home_team);
  assert.doesNotMatch($('#public-match-bootstrap').text(), /<script>|SECRET_PROVIDER_URL/);
  assert.equal($('#featured-matches img').length, 2);
  assert.equal($('#featured-matches .team-name').first().text(), row.home_team);
  assert.ok($('img').toArray().every(node => $(node).attr('onerror') === "this.onerror=null;this.src='/assets/images/default-logo.jpg';"));
  assert.match(html, /النتيجة عند تحديث الجدول/);
  assert.match(html, /&lt;script&gt;/);
});

test('empty daily snapshot keeps the ordinary loading state without fabricated matches', () => {
  const html = prerenderHomepage(markup, [], () => 'none', new Date('2026-10-05T10:00:00Z'));
  assert.equal(load(html)('#loading').length, 1);
  assert.equal(load(html)('.prerendered-match').length, 0);
});

test('initial visible cards put live games before soon, later, unavailable and finished games', () => {
  const row = (name, time, status) => ({ ...fixture, home_team: name, kickoff_time: `2026-10-05T${time}:00Z`, payload: { status } });
  const rows = [row('Ended', '13:00', 'FT'), row('Later', '20:00', 'NS'), row('Soon', '18:15', 'NS'),
    row('Live', '17:30', '1H'), row('Postponed', '10:00', 'PST')];
  const $ = load(prerenderHomepage(markup, rows, () => 'fixture', new Date('2026-10-05T18:00:00Z')));
  assert.deepEqual($('#featured-matches .team-name').toArray().filter((_, index) => index % 2 === 0).map(node => $(node).text()),
    ['Live', 'Soon', 'Later', 'Postponed', 'Ended']);
});

test('initial schedule uses the ordinary team layout with safe real logos and a local fallback', () => {
  const row = { ...fixture, payload: { status: 'NS', homeLogo: 'https://cdn.example/egypt.png', awayLogo: 'javascript:alert(1)' } };
  const $ = load(prerenderHomepage(markup, [row], () => 'logos', new Date('2026-10-05T10:00:00Z')));
  const card = $('#featured-matches .prerendered-match.match-card');
  assert.equal(card.find('.teams .team').length, 2);
  assert.equal(card.find('.team img').eq(0).attr('src'), 'https://cdn.example/egypt.png');
  assert.equal(card.find('.team img').eq(1).attr('src'), '/assets/images/default-logo.jpg');
  assert.equal(card.find('.team img').eq(0).attr('width'), '50');
  assert.equal(card.find('.team img').eq(0).attr('alt'), fixture.home_team);
  const expectedClock = new Intl.DateTimeFormat('ar-MA-u-nu-latn', {
    timeZone: 'Africa/Casablanca', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(row.kickoff_time));
  assert.equal(card.find('.match-info .time').text(), expectedClock);
  assert.doesNotMatch($.html(), /javascript:/);
});

test('first paint puts upcoming fixtures ahead of stale unconfirmed states while keeping finals last', () => {
  const row = (name, time, status) => ({ ...fixture, home_team: name, kickoff_time: `2026-10-05T${time}:00Z`,
    payload: { status, sourceCheckedAt: '2026-10-05T17:00:00Z' } });
  const rows = [row('Later', '21:00', 'NS'), row('Started', '17:55', 'NS'), row('Ended', '15:00', 'FT'),
    row('Soon', '18:20', 'NS'), row('Live', '17:30', '2H')];
  const $ = load(prerenderHomepage(markup, rows, () => 'fixture', new Date('2026-10-05T18:00:00Z')));
  assert.deepEqual($('#featured-matches .team-name').toArray().filter((_, index) => index % 2 === 0).map(node => $(node).text()),
    ['Soon', 'Later', 'Started', 'Live', 'Ended']);
});

test('public schedule links only to statistics pages and never serializes playback resources', () => {
  const row = { ...fixture, channel: 'On Sport Plus', payload: {
    ...fixture.payload, broadcast: { channels: ['On Sport Plus'] },
    streamUrl: 'https://private.example/stream.m3u8', playerUrl: 'https://fabor.sbs/739184.html'
  } };
  const html = prerenderHomepage(markup, [row], () => 'fixture-1', new Date('2026-10-05T10:00:00Z'));
  const $ = load(html);
  assert.doesNotMatch(html, /On Sport Plus|private\.example|fabor\.sbs|\.m3u8/);
  for (const link of $('.prerendered-match a').toArray()) {
    assert.equal($(link).attr('href'), '/match/fixture-1/');
  }
});
