const { load } = require('cheerio');
const { sourceMatchState } = require('../shared/match-lifecycle.mjs');

function dateKey(value) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(value));
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function renderScheduleCard(row, slug) {
  const payload = row.payload || {};
  const kickoff = row.kickoff_time || payload.scheduledAt;
  const time = new Intl.DateTimeFormat('ar-MA', {
    timeZone: 'Africa/Casablanca', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23'
  }).format(new Date(kickoff));
  const state = sourceMatchState(payload);
  const score = /^\d+\s*-\s*\d+$/.test(String(payload.score || '')) ? payload.score : '';
  const logo = value => {
    try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return escapeHtml(url.href); } catch {}
    return '/assets/images/default-logo.jpg';
  };
  const clock = new Intl.DateTimeFormat('ar-MA-u-nu-latn', {
    timeZone: 'Africa/Casablanca', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(kickoff));
  return `<article class="prerendered-match match-card" data-fixture-day="${dateKey(kickoff)}">
  <h3 class="teams" aria-label="${escapeHtml(row.home_team)} ضد ${escapeHtml(row.away_team)}">
    <span class="team"><img src="${logo(payload.homeLogo || payload.homeTeam?.logo)}" alt="${escapeHtml(row.home_team)}" width="50" height="50" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='/assets/images/default-logo.jpg';"><span class="team-name">${escapeHtml(row.home_team)}</span></span>
    <span class="match-info"><span class="score" dir="ltr">${escapeHtml(score || 'VS')}</span><time class="time" datetime="${escapeHtml(new Date(kickoff).toISOString())}" title="${escapeHtml(time)} · توقيت المغرب">${escapeHtml(clock)}</time></span>
    <span class="team"><img src="${logo(payload.awayLogo || payload.awayTeam?.logo)}" alt="${escapeHtml(row.away_team)}" width="50" height="50" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='/assets/images/default-logo.jpg';"><span class="team-name">${escapeHtml(row.away_team)}</span></span>
  </h3>
  <div class="prerendered-meta"><span>${escapeHtml(row.league || 'كرة القدم')}</span><a href="/match/${encodeURIComponent(slug)}/">نتيجة المباراة وإحصائياتها</a></div>
  ${score ? `<p>${state === 'ended' ? 'النتيجة النهائية' : 'النتيجة عند تحديث الجدول'}: <b dir="ltr">${escapeHtml(score)}</b></p>` : ''}
</article>`;
}

function prerenderHomepage(html, rows, matchSlug, now = new Date()) {
  const $ = load(html);
  const today = dateKey(now);
  const [year, month, day] = today.split('-').map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const groups = { today: [], tomorrow: [] };
  const phase = row => sourceMatchState(row.payload || {}) === 'live' ? 0
    : sourceMatchState(row.payload || {}) === 'ended' ? 3
    : sourceMatchState(row.payload || {}) === 'unavailable' ? 2 : 1;
  const ordered = [...rows].sort((a, b) => phase(a) - phase(b)
    || (phase(a) === 0 ? -1 : 1) * (Date.parse(a.kickoff_time) - Date.parse(b.kickoff_time)));
  for (const row of ordered) {
    const key = dateKey(row.kickoff_time || row.payload?.scheduledAt);
    if (key === today) groups.today.push(renderScheduleCard(row, matchSlug(row)));
    else if (key === tomorrow) groups.tomorrow.push(renderScheduleCard(row, matchSlug(row)));
  }
  for (const [selector, cards] of [['#featured-matches', groups.today], ['#today-matches', groups.today], ['#tomorrow-matches', groups.tomorrow]]) {
    if (!cards.length || !$(selector).length) continue;
    $(selector).html(cards.join('\n')).attr('data-prerendered-day', today);
  }
  $('#public-match-bootstrap').remove();
  const bootstrap = rows.map(row => {
    const payload = row.payload || {};
    const safeLogo = value => {
      try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return url.href; } catch {}
      return '';
    };
    return { id: row.id, match_id: row.match_id, source: 'kooora', active: row.active !== false,
      home_team: row.home_team, away_team: row.away_team, league: row.league, kickoff_time: row.kickoff_time,
      updated_at: row.updated_at, payload: Object.fromEntries(['status', 'score', 'isLive', 'isFinished', 'liveMinute',
        'liveExtraMinute', 'homeLogo', 'awayLogo', 'sourceCheckedAt', 'finishConfirmedAt']
        .filter(key => payload[key] !== undefined).map(key => [key, key.endsWith('Logo') ? safeLogo(payload[key]) : payload[key]])) };
  });
  const observed = Math.max(0, ...bootstrap.map(row => Date.parse(row.payload.sourceCheckedAt || row.updated_at || '') || 0));
  const json = JSON.stringify({ version: 1, generatedAt: new Date(observed).toISOString(), matches: bootstrap })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  if (bootstrap.length && Buffer.byteLength(json) <= 4 * 1024 * 1024) {
    $('body').append($('<script>').attr({ id: 'public-match-bootstrap', type: 'application/json' }).text(json));
  }
  return $.html();
}

module.exports = { dateKey, prerenderHomepage, renderScheduleCard };
