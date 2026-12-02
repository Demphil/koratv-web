// assets/js/matches.js

import {
  getTodayMatches,
  getTomorrowMatches,
  getCachedMatchSnapshot,
  getInitialMatchSnapshot,
  getMoroccoWallClockNow,
  getMoroccoDay,
  getMoroccoDateKey,
  getNextMoroccoDayDelay
} from './api.js?v=20261130-refresh1';
import { frontendMatchState, sourceMatchState, matchDisplayState, compareMatchPriority, preferMatchUpdate, matchObservationTime } from '../../shared/match-lifecycle.mjs?v=20261130-refresh1';

const STREAM_API_ORIGIN = window.__MATCHES_API_ORIGIN__ || 'https://stream-api.koratv.click';
const PLAYER_ORIGIN = 'https://medic.cymru';
const PLAYER_PATH = '/739184.html';

const publicSupabaseConfig = window.__SUPABASE_CONFIG__ || {};
const supabaseClient = window.supabase?.createClient && publicSupabaseConfig.url && publicSupabaseConfig.anonKey
  ? window.supabase.createClient(publicSupabaseConfig.url, publicSupabaseConfig.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null;

if (!supabaseClient) console.info('[MATCHES] Public Supabase client is not configured; using the server match feed.');

const DOM = {
  featuredContainer: document.getElementById('featured-matches'),
  broadcastContainer: document.getElementById('broadcast-matches'),
  todayContainer: document.getElementById('today-matches'),
  tomorrowContainer: document.getElementById('tomorrow-matches'),
  loadingScreen: document.getElementById('loading'),
  todayTab: document.getElementById('today-tab'),
  tomorrowTab: document.getElementById('tomorrow-tab'),
};
let waitingMatchId = '';

function hideLoading() {
  if (DOM.loadingScreen) DOM.loadingScreen.style.display = 'none';
}

window.openWaitModal = function(message) {
    const modal = document.getElementById('wait-modal');
    if (modal) {
        const titleElement = modal.querySelector('h2, h3');
        if (titleElement) titleElement.innerText = 'حالة البث المباشر';
        const msgElement = modal.querySelector('p');
        if (msgElement && message) msgElement.innerText = message;
        modal.style.display = 'flex';
    } else if (message) {
        alert(message);
    }
}

window.closeWaitModal = function() {
    waitingMatchId = '';
    const modal = document.getElementById('wait-modal');
    if (modal) modal.style.display = 'none';
}

// تصحيح التوقيت الذكي لتجاهل أخطاء قاعدة البيانات والمسافات المخفية (مثل 12:00)
function matchStartDate(match) {
  if (match?.scheduledAt) {
    const scheduledDate = new Date(match.scheduledAt);
    if (!Number.isNaN(scheduledDate.getTime())) return scheduledDate;
  }

  if (match?.time && match.time !== 'مباشر الآن' && match.time.includes(':')) {
    // إزالة ^ و $ من البحث لكي نلتقط الوقت حتى لو كان محاطاً بمسافات مخفية
    const timeMatch = String(match.time).match(/(\d{1,2}):(\d{2})/);
    if (timeMatch) {
      let hour = Number(timeMatch[1]);
      const minute = Number(timeMatch[2]);
      
      const now = new Date();
      return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0);
    }
  }

  return null;
}

function liveMinuteText(match, matchDate) {
  if (match.awaitingSourceConfirmation) return 'جار التحديث';
  const explicit = match.liveMinute == null ? NaN : Number(match.liveMinute);
  const extra = Math.max(0, Number(match.liveExtraMinute) || 0);
  return Number.isFinite(explicit) && explicit >= 0 ? `${Math.round(explicit)}${extra ? `+${extra}` : ''}'` : 'مباشر';
}

function scoreMarkup(value) {
  const parts = String(value || '').match(/^(\d+)\s*-\s*(\d+)$/);
  return parts ? `<span class="team-score-pair"><span data-score-side="home">${parts[1]}</span><span aria-hidden="true">-</span><span data-score-side="away">${parts[2]}</span></span>` : 'VS';
}

function cardsTotal(cards) {
  if (typeof cards === 'number') return Number.isFinite(cards) ? cards : 0;
  if (!cards || typeof cards !== 'object') return 0;
  const home = Number(cards.home ?? cards.homeTeam ?? cards.local ?? 0);
  const away = Number(cards.away ?? cards.awayTeam ?? cards.visitor ?? 0);
  return (Number.isFinite(home) ? home : 0) + (Number.isFinite(away) ? away : 0);
}

function cardsSide(cards, side) {
  if (!cards || typeof cards !== 'object') return 0;
  const value = side === 'home'
    ? Number(cards.home ?? cards.homeTeam ?? cards.local ?? 0)
    : Number(cards.away ?? cards.awayTeam ?? cards.visitor ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function renderLiveData(match, matchDate, isLive) {
  if (!isLive && match.playbackState !== 'ended') return '';
  const score = scoreMarkup(match.score);
  const goals = Array.isArray(match.goals) ? match.goals.filter((goal) => goal?.player).slice(0, 4) : [];
  const minute = match.playbackState === 'ended' ? 'نهاية المباراة' : liveMinuteText(match, matchDate);
  const yellowHome = cardsSide(match.yellowCards, 'home');
  const yellowAway = cardsSide(match.yellowCards, 'away');
  const redHome = cardsSide(match.redCards, 'home');
  const redAway = cardsSide(match.redCards, 'away');
  return `
    <div class="live-data-strip" aria-label="بيانات المباراة الحية">
      <span class="live-stat"><i class="fas fa-stopwatch" aria-hidden="true"></i>${minute}</span>
      <span class="live-stat live-stat-score">${score}</span>
      <span class="live-stat"><span class="card-dot yellow"></span>${cardsTotal(match.yellowCards)}</span>
      <span class="live-stat"><span class="card-dot red"></span>${cardsTotal(match.redCards)}</span>
    </div>
    <div class="live-detail-panel" aria-label="تفاصيل مباشرة">
      <div>
        <small>الدقيقة</small>
        <strong>${minute}</strong>
      </div>
      <div>
        <small>الصفراء</small>
        <strong><span class="card-dot yellow"></span>${yellowHome} - ${yellowAway}</strong>
      </div>
      <div>
        <small>الحمراء</small>
        <strong><span class="card-dot red"></span>${redHome} - ${redAway}</strong>
      </div>
    </div>
    ${goals.length ? `
      <div class="match-scorers" aria-label="مسجلو الأهداف">
        ${goals.map((goal) => `<span><i class="fas fa-futbol" aria-hidden="true"></i>${goal.minute ? `${goal.minute}' ` : ''}${goal.player}</span>`).join('')}
      </div>
    ` : ''}
  `;
}

function renderMatch(match) {
  if (!match || !match.homeTeam || !match.awayTeam) return '';

  const { homeTeam, awayTeam } = match;
  const homeTeamName = homeTeam.name;
  const awayTeamName = awayTeam.name;
  const homeLogo = homeTeam.logo || 'assets/images/default-logo.jpg';
  const awayLogo = awayTeam.logo || 'assets/images/default-logo.jpg';
  const matchId = `${homeTeamName}_vs_${awayTeamName}`
    .toLocaleLowerCase('ar').trim().replace(/\s+/g, '_');
  const stableId = match.matchId || match.match_id || `${matchId}-${match.scheduledAt?.slice(0, 10) || 'undated'}`;
  const publicWatchId = opaqueWatchId(stableId);
  const watchUrl = playerUrlForMatch(stableId);
  
  // ==========================================
  // 🚀 الإصلاح الجذري لمشكلة منتصف الليل والتوقيت
  // ==========================================
  const now = new Date();
  let matchDate = null;

  try {
      if (typeof matchStartDate === 'function') {
          matchDate = matchStartDate(match);
      }
      if (!matchDate && match.scheduledAt) {
          matchDate = new Date(match.scheduledAt);
      }
  } catch (e) {}
  
  let diffMins;
  // إذا كان الوقت سليماً وقابلاً للقراءة، نحسب الفارق
  if (matchDate && !isNaN(matchDate.getTime())) {
      diffMins = (matchDate - now) / 60000;
  } else if (match.time === 'مباشر الآن' || match.time === 'جاري الآن') {
      diffMins = 0;
  } else {
      // 🛡️ الحماية: إذا فشل النظام في معرفة الوقت (بسبب تغيير اليوم)،
      // نعتبر المباراة بعيدة جداً (9999 دقيقة) كي لا تفتح بالخطأ أبداً!
      diffMins = 9999; 
  }

  const selectedWindow = match.selectedForBroadcast === true && Number.isFinite(diffMins)
    && diffMins <= 30 && diffMins >= (sourceMatchState(match) === 'live' ? -1440 : -180) && sourceMatchState(match) !== 'unavailable';
  const lifecycleState = match.scheduleOnly === true && !selectedWindow ? 'upcoming' : frontendMatchState(match, diffMins);
  const displayState = matchDisplayState(match);
  match = { ...match, playbackState: lifecycleState };
  const isEnded = displayState === 'ended';
  const isLive = displayState === 'live';
  const isPaused = match.broadcastPaused === true || match.resourceStatus === 'PAUSED';
  const isSoon = displayState === 'upcoming' && diffMins > 0 && diffMins <= 60;
  const hasKnownSource = match.sourceAvailable === true || Boolean(match.channelName);
  const canOpenSecurePlayer = match.selectedForBroadcast === true && (lifecycleState === 'live' || isPaused) && !isEnded && (match.scheduleOnly !== true || selectedWindow);
  const canOpenInformation = match.selectedForBroadcast !== true;
  const disabledReason = isEnded
    ? 'ended'
    : match.scheduleOnly === true && !selectedWindow
      ? 'status_pending'
    : match.selectedForBroadcast !== true
      ? 'not_selected'
    : lifecycleState !== 'live'
      ? 'upcoming'
      : !hasKnownSource
        ? 'channel_unavailable'
        : 'source_unavailable';
  const linkAttributes = canOpenSecurePlayer
    ? `href="${watchUrl}" target="_blank" rel="noopener noreferrer" data-secure-match-id="${encodeURIComponent(stableId)}"`
    : canOpenInformation ? `href="${watchUrl}${watchUrl.includes('?') ? '&amp;' : '?'}view=details" target="_blank" rel="noopener noreferrer" data-information-match-id="${encodeURIComponent(stableId)}"`
    : `href="#wait-modal" data-disabled-reason="${disabledReason}"`;
  const linkClass = canOpenSecurePlayer || canOpenInformation ? 'clickable' : 'not-clickable';

  let timeText = match.time;
  
  if (match.time !== 'مباشر الآن' && match.time !== 'تحدد لاحقا') {
      if (matchDate && !isNaN(matchDate.getTime())) {
          timeText = matchDate.toLocaleTimeString('ar-EG-u-nu-latn', {
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
              timeZone: 'Africa/Casablanca'
          });
      }
  }

  let statusBadge = '';
  let matchStatusClass = '';
  
  if (isEnded) {
      statusBadge = '<span class="live-badge ended">انتهت</span>';
      timeText = match.score && match.score !== 'VS' ? `<span class="live-score">${scoreMarkup(match.score)}</span>` : 'انتهت';
      matchStatusClass = 'is-ended';
  } else if (displayState === 'pending') {
      statusBadge = '<span class="live-badge soon">جار التحديث</span>';
  } else if (match.scheduleOnly === true && !selectedWindow) {
      statusBadge = '<span class="live-badge soon">الموعد</span>';
  } else if (isPaused) {
      statusBadge = '<span class="live-badge ended">البث موقوف</span>';
      matchStatusClass = 'is-paused';
      if (match.score && match.score.includes('-')) timeText = `<span class="live-score">${scoreMarkup(match.score)}</span>`;
  } else if (isSoon) {
      timeText = '<span class="soon-text-blink">تبدأ قريباً</span>';
      statusBadge = '<span class="live-badge soon">قريباً</span>';
  } else if (isLive) {
      statusBadge = match.awaitingSourceConfirmation ? '<span class="live-badge soon">جار التحديث</span>' : '<span class="live-badge live">جارية</span>';
      matchStatusClass = 'is-live';
      if (match.score && match.score.includes('-')) {
          timeText = `<span class="live-score">${scoreMarkup(match.score)}</span>`;
      }
  }

  return `
    <a ${linkAttributes} class="match-card-link ${linkClass}">
      <article class="match-card ${matchStatusClass}" data-match-id="${stableId}" data-watch-id="${publicWatchId}">
        ${statusBadge}
        <div class="teams">
          <div class="team">
            <img src="${homeLogo}" alt="${homeTeamName}" loading="lazy" decoding="async" width="50" height="50" onerror="this.onerror=null;this.src='assets/images/default-logo.jpg';">
            <span class="team-name">${homeTeamName}</span>
          </div>
          <div class="match-info">
            <span class="score">${scoreMarkup(match.score)}</span>
            <span class="time">${timeText}</span>
          </div>
          <div class="team">
            <img src="${awayLogo}" alt="${awayTeamName}" loading="lazy" decoding="async" width="50" height="50" onerror="this.onerror=null;this.src='assets/images/default-logo.jpg';">
            <span class="team-name">${awayTeamName}</span>
          </div>
        </div>
        ${renderLiveData(match, matchDate, isLive)}
        ${canOpenSecurePlayer && match.selectedForBroadcast ? '<span class="match-watch-action"><i class="fas fa-play" aria-hidden="true"></i> مشاهدة</span>' : ''}
        ${canOpenInformation ? '<span class="match-info-action">تفاصيل المباراة</span>' : ''}
      </article>
    </a>
  `;
}

function normalizeMatchName(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/سان دي(?:ي)?[غج]و/gi, 'سان دييغو')
    .toLocaleLowerCase('ar');
}

function matchCanonicalKey(match) {
  const first = normalizeMatchName(match.homeTeam?.name || match.homeTeam);
  const second = normalizeMatchName(match.awayTeam?.name || match.awayTeam);
  const teams = [first, second].sort().join('|');
  const date = String(match.scheduledAt || '').slice(0, 10) || String(match.time || '');
  return `${teams}|${date}`;
}

function matchCompletenessScore(match) {
  let score = 0;
  if (match.resourceStatus === 'PAUSED' || match.broadcastPaused === true) score += 1000;
  if (match.resourceStatus === 'ASSIGNED') score += 100;
  if (match.playbackState === 'live') score += 14;
  if (match.playbackState === 'ended') score += 8;
  if (match.homeTeam?.logo) score += 4;
  if (match.awayTeam?.logo) score += 4;
  if (match.score && match.score !== 'VS') score += 5;
  if (Number.isFinite(Number(match.liveMinute))) score += 3;
  if (cardsTotal(match.yellowCards) || cardsTotal(match.redCards)) score += 3;
  if (Array.isArray(match.goals) && match.goals.length) score += 2;
  return score;
}

function dedupeMatches(matches) {
  const byKey = new Map();
  for (const match of matches) {
    const key = matchCanonicalKey(match);
    const current = byKey.get(key);
    const preferred = preferMatchUpdate(current, match);
    const sameAuthority = current && matchObservationTime(current) === matchObservationTime(match)
      && sourceMatchState(current) === sourceMatchState(match);
    if (!current || (preferred === match && (!sameAuthority || matchCompletenessScore(match) > matchCompletenessScore(current)))) {
      byKey.set(key, match);
    }
  }
  return [...byKey.values()];
}

function matchIdentity(match) {
  return match.matchId || match.match_id || `${match.homeTeam.name}-${match.awayTeam.name}-${match.scheduledAt?.slice(0, 10) || 'undated'}`;
}

function opaqueWatchId(value) {
  let hash = 0xcbf29ce484222325n;
  const text = String(value || '');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return String(hash).padStart(20, '0');
}

function playerUrlForMatch(matchId) {
  const url = new URL(PLAYER_PATH, PLAYER_ORIGIN);
  url.searchParams.set('match', opaqueWatchId(matchId));
  return url.href;
}

function setupSecurePlayerLinks() {
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('.match-card-link.not-clickable[data-disabled-reason]');
    if (!link) return;
    event.preventDefault();
    const id = link.querySelector('[data-match-id]')?.dataset.matchId;
    const current = displayedMatches && [...displayedMatches.today, ...displayedMatches.tomorrow]
      .find(match => matchIdentity(match) === id);
    // Recheck the clock on the user's click, even if a background timer was throttled.
    const refreshed = current && createMatchElement(current);
    const href = refreshed?.getAttribute('href');
    if (href && href !== '#wait-modal') {
      window.closeWaitModal();
      window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    waitingMatchId = id || '';
    const messages = {
      upcoming: 'سيُفتح البث قبل بداية المباراة بثلاثين دقيقة.',
      status_pending: 'سيُفتح البث قبل بداية المباراة بثلاثين دقيقة.',
      ended: 'انتهت المباراة وتم إغلاق البث.',
      not_selected: 'هذه المباراة غير متاحة للمشاهدة.',
      channel_unavailable: 'لم تُحدد القناة الناقلة بعد.',
      source_unavailable: 'القناة معروفة لكن مصدر التشغيل لم يجهز بعد. سيتم تحديثها تلقائياً.'
    };
    const reason = refreshed?.dataset.disabledReason || link.dataset.disabledReason;
    window.openWaitModal?.(messages[reason] || 'البث غير متاح حالياً.');
  });
}

function refreshWaitingMatch() {
  if (!waitingMatchId || !displayedMatches) return;
  const current = [...displayedMatches.today, ...displayedMatches.tomorrow]
    .find(match => matchIdentity(match) === waitingMatchId);
  if (!current) return;
  const card = createMatchElement(current);
  if (card.hasAttribute('data-secure-match-id')) window.closeWaitModal();
}

function matchRenderSignature(match) {
  const minutesUntilStart = ((matchStartDate(match)?.getTime() || 0) - Date.now()) / 60000;
  return [
    matchIdentity(match),
    match.scheduledAt || '',
    match.time || '',
    match.score || '',
    match.playbackState || '',
    match.scheduleOnly === true,
    match.selectedForBroadcast === true,
    match.liveExtraMinute || 0,
    frontendMatchState(match, minutesUntilStart),
    matchDisplayState(match), match.status || '', match.isLive, match.isFinished, match.awaitingSourceConfirmation,
    minutesUntilStart > 0 && minutesUntilStart <= 60,
    match.resourceStatus || '', match.broadcastPaused, match.sourceReady, match.sourceAvailable, match.channelName || '',
    match.homeTeam?.name || '', match.awayTeam?.name || '',
    Number.isFinite(Number(match.liveMinute)) ? String(match.liveMinute) : '',
    JSON.stringify(match.yellowCards || null),
    JSON.stringify(match.redCards || null),
    JSON.stringify(match.goals || null),
    match.homeTeam?.logo || '',
    match.awayTeam?.logo || ''
  ].join('|');
}

function createMatchElement(match) {
  const template = document.createElement('template');
  template.innerHTML = renderMatch({ ...match, matchId: matchIdentity(match) }).trim();
  return template.content.firstElementChild;
}

function renderSection(container, matches, message) {
    if (!container) return;
  const nextMatches = matches || [];
  const signature = nextMatches.map(matchRenderSignature).join('||');
  if (container.dataset.matchSignature === signature) return;
  container.dataset.matchSignature = signature;
  if (!nextMatches.length) {
    container.innerHTML = `<div class="no-matches"><i class="fas fa-futbol"></i><p>${message}</p></div>`;
    return;
  }

  const existing = new Map([...container.children].map(element => [element.dataset.matchIdentity, element]));
  const elements = nextMatches.map(match => {
    const id = matchIdentity(match);
    const key = matchRenderSignature(match);
    const previous = existing.get(id);
    const element = previous?.dataset.renderSignature === key ? previous : createMatchElement(match);
    element.dataset.matchIdentity = id;
    element.dataset.renderSignature = key;
    return element;
  });
  const keep = new Set(elements);
  for (const child of [...container.children]) if (!keep.has(child)) child.remove();
  elements.forEach((element, index) => {
    if (container.children[index] !== element) container.insertBefore(element, container.children[index] || null);
  });
}

function compareBroadcastPriority(a, b, now = new Date()) {
  return compareMatchPriority(a, b, now.getTime());
}

let displayedMatches;
let matchBoundaryTimer;

function scheduleMatchBoundary() {
  clearTimeout(matchBoundaryTimer);
  if (!displayedMatches) return;
  const now = Date.now();
  const boundaries = [...displayedMatches.today, ...displayedMatches.tomorrow].flatMap(match => {
    const kickoff = matchStartDate(match)?.getTime();
    const observed = matchObservationTime(match);
    return Number.isFinite(kickoff) ? [kickoff - 60 * 60000, kickoff - 30 * 60000, kickoff,
      ...(observed ? [observed + 10 * 60000 + 1] : [])] : [];
  }).filter(time => time > now);
  if (!boundaries.length) return;
  matchBoundaryTimer = setTimeout(() => {
    if (!document.hidden && displayedMatches) renderMatchCollections(displayedMatches.today, displayedMatches.tomorrow);
  }, Math.max(25, Math.min(2147483647, Math.min(...boundaries) - now + 25)));
}

function renderMatchCollections(rawTodayMatches, rawTomorrowMatches) {
  displayedMatches = { today: rawTodayMatches, tomorrow: rawTomorrowMatches };
  hideLoading();
  const allMatches = dedupeMatches([...rawTodayMatches, ...rawTomorrowMatches]
    .filter(match => match?.homeTeam?.name && match?.awayTeam?.name && matchStartDate(match)));
  const now = new Date();

  const trueTodayMatches = [];
  const trueTomorrowMatches = [];

  allMatches.forEach(match => {
      const day = getMoroccoDay(match.scheduledAt, new Date());
      if (day === 'today') trueTodayMatches.push(match);
      else if (day === 'tomorrow') trueTomorrowMatches.push(match);
  });

  function sortMatches(a, b) {
      return compareBroadcastPriority(a, b, now);
  }

  trueTodayMatches.sort(sortMatches);
  trueTomorrowMatches.sort(sortMatches);

  renderSection(DOM.featuredContainer, trueTodayMatches, 'لا توجد مواجهات جارية أو قادمة اليوم.');
  renderSection(DOM.broadcastContainer, trueTodayMatches, 'لا توجد مواجهات اليوم.');
  renderSection(DOM.todayContainer, trueTodayMatches, 'لا توجد مواجهات اليوم.');
  renderSection(DOM.tomorrowContainer, trueTomorrowMatches, 'لا توجد مواجهات غداً.');
  refreshWaitingMatch();
  scheduleMatchBoundary();
}

let renderRequest = 0;
async function loadAndRenderMatches(options = {}) {
  const request = ++renderRequest;
  const [rawTodayMatches, rawTomorrowMatches] = await Promise.all([
    getTodayMatches({ ...options, throwOnError: true }),
    getTomorrowMatches({ ...options, throwOnError: true })
  ]);

  if (request === renderRequest) renderMatchCollections(rawTodayMatches, rawTomorrowMatches);
}

function renderCachedMatchesImmediately() {
  const snapshot = getInitialMatchSnapshot();
  if (!snapshot.fromBootstrap && DOM.featuredContainer?.querySelector('[data-fixture-day], .match-card')) return false;
  if (!snapshot.today.length && !snapshot.tomorrow.length) return false;
  renderMatchCollections(snapshot.today, snapshot.tomorrow);
  return true;
}

window.refreshLiveMatches = () => loadAndRenderMatches({ force: true }).catch(error => {
  console.error('[MATCHES] manual refresh failed:', error);
});

function startLiveRefresh() {
    let displayedDay = getMoroccoDateKey(), rolloverTimer, refreshTimer, updates, revision;
    const checkDayChange = () => {
        const nextDay = getMoroccoDateKey();
        if (nextDay === displayedDay) return false;
        displayedDay = nextDay;
        const snapshot = getCachedMatchSnapshot();
        renderMatchCollections(snapshot.today, snapshot.tomorrow);
        return true;
    };
    const scheduleRollover = () => {
        clearTimeout(rolloverTimer);
        rolloverTimer = setTimeout(() => {
            checkDayChange();
            loadAndRenderMatches({ force: true }).catch(error => console.warn('[MATCHES] day rollover failed:', error));
            scheduleRollover();
        }, getNextMoroccoDayDelay());
    };
    const refresh = () => {
        if (document.hidden) return;
        checkDayChange();
        if (displayedMatches) renderMatchCollections(displayedMatches.today, displayedMatches.tomorrow);
        loadAndRenderMatches({ force: true }).catch(error => console.warn('[MATCHES] live refresh failed:', error));
    };
    const startPolling = () => {
        clearInterval(refreshTimer);
        refreshTimer = setInterval(refresh, 30000);
    };
    const connectUpdates = () => {
        updates?.close();
        if (typeof EventSource !== 'function') return;
        updates = new EventSource(`${STREAM_API_ORIGIN}/api/broadcast-events`);
        updates.addEventListener('control', event => {
            try {
                const next = JSON.parse(event.data).revision;
                if (revision !== undefined && next !== revision) window.refreshLiveMatches();
                revision = next;
            } catch {}
        });
    };
    scheduleRollover(); startPolling(); connectUpdates();
    window.addEventListener('pagehide', () => {
        clearTimeout(rolloverTimer); clearTimeout(matchBoundaryTimer); clearInterval(refreshTimer); updates?.close();
    });
    window.addEventListener('pageshow', event => { if (event.persisted) {
      checkDayChange(); scheduleRollover(); startPolling(); connectUpdates(); refresh();
    } });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
}

function setupTabs() {
    const handleTabClick = (activeTab, inactiveTab, activeContainer, inactiveContainer) => {
        if (!activeTab || !inactiveTab || !activeContainer || !inactiveContainer) return;
        activeTab.classList.add('active');
        inactiveTab.classList.remove('active');
        activeContainer.classList.add('active');
        inactiveContainer.classList.remove('active');
        activeContainer.style.display = 'grid';
        inactiveContainer.style.display = 'none';
    };

    DOM.todayTab?.addEventListener('click', () => {
        handleTabClick(DOM.todayTab, DOM.tomorrowTab, DOM.todayContainer, DOM.tomorrowContainer);
    });

    DOM.tomorrowTab?.addEventListener('click', () => {
        handleTabClick(DOM.tomorrowTab, DOM.todayTab, DOM.tomorrowContainer, DOM.todayContainer);
    });
    return () => window.PublisherAdWindow?.register('matches', {
        capture: () => ({ tab: DOM.tomorrowTab?.classList.contains('active') ? 'tomorrow' : 'today', day: getMoroccoDateKey() }),
        restore: saved => {
            if (!saved || !['today', 'tomorrow'].includes(saved.tab) || saved.day !== getMoroccoDateKey()) return false;
            if (saved.tab === 'tomorrow') handleTabClick(DOM.tomorrowTab, DOM.todayTab, DOM.tomorrowContainer, DOM.todayContainer);
            else handleTabClick(DOM.todayTab, DOM.tomorrowTab, DOM.todayContainer, DOM.tomorrowContainer);
            return true;
        }
    });
}

document.addEventListener('DOMContentLoaded', () => {
    const currentDay = getMoroccoDateKey();
    const promoted = [...(DOM.tomorrowContainer?.querySelectorAll('[data-fixture-day]') || [])]
      .filter(card => card.dataset.fixtureDay === currentDay);
    for (const container of document.querySelectorAll('[data-prerendered-day]')) {
        if (container.dataset.prerenderedDay === currentDay) continue;
        container.replaceChildren(...(container === DOM.featuredContainer || container === DOM.todayContainer
          ? promoted.map(card => card.cloneNode(true)) : []));
    }
    const registerMatchState = setupTabs();
  setupSecurePlayerLinks();
    renderCachedMatchesImmediately();
    loadAndRenderMatches({ force: true }).then(registerMatchState).catch(error => {
        console.error("An error occurred while loading matches:", error);
        hideLoading();
    });
    startLiveRefresh();
});
