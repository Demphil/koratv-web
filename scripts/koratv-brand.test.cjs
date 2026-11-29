const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('cheerio');
const { brandHtml, HOME_TITLE, HOME_DESCRIPTION } = require('./koratv-brand.cjs');
const { rewriteHtml } = require('./migrate-korafabor.cjs');

test('KoraTV branding is idempotent, preserves behavior and aligns homepage metadata', () => {
  const original = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const first = brandHtml(original, 'index.html');
  assert.equal(brandHtml(first, 'index.html'), first);
  const $ = load(first), before = load(original);
  assert.equal($('title').text(), HOME_TITLE);
  assert.equal($('meta[name="description"]').attr('content'), HOME_DESCRIPTION);
  assert.equal($('link[href*="koratv-red-pages.css"]').length, 1);
  assert.equal($('script[src*="app-showcase.js"]').length, 1);
  assert.equal($('html').hasClass('koratv-red-theme'), true);
  assert.equal($('.app-promotion').html(), before('.app-promotion').html());
  assert.equal($('script[src*="matches.js"]').attr('src'), before('script[src*="matches.js"]').attr('src'));
  const graph = JSON.parse($('script[type="application/ld+json"]').text())['@graph'];
  assert.equal(graph.find(node => node['@type'] === 'WebPage').name, HOME_TITLE);
  assert.equal($('meta[name="keywords"]').length, 0);
});

test('results and news retain their own factual titles, noindex and canonical', () => {
  const original = '<html><head><title>Team A 2 - 1 Team B</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="https://koratv.click/match/result/"></head><body><main class="match-detail"><h1>Team A vs Team B</h1></main></body></html>';
  const $ = load(brandHtml(original, 'match/result/index.html'));
  assert.equal($('title').text(), 'Team A 2 - 1 Team B');
  assert.equal($('h1').text(), 'Team A vs Team B');
  assert.equal($('meta[name="robots"]').attr('content'), 'noindex,follow');
  assert.equal($('link[rel="canonical"]').attr('href'), 'https://koratv.click/match/result/');
  const verification = 'google-site-verification: googleabc123.html';
  assert.equal(brandHtml(verification, 'googleabc123.html'), verification);
  const foreign = original.replace('https://koratv.click', 'https://fraja.online');
  assert.equal(brandHtml(foreign, 'index.html'), foreign);
});

test('KoraFabor builds keep yellow identity and do not inherit KoraTV red styles or logo metadata', () => {
  const original = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const $ = load(rewriteHtml(brandHtml(original, 'index.html'), 'index.html'));
  assert.equal($('html').hasClass('korafabor-theme'), true);
  assert.equal($('html').hasClass('koratv-red-theme'), false);
  assert.equal($('[href*="koratv-red-pages"],.koratv-depth').length, 0);
  assert.equal($('meta[name="theme-color"]').attr('content'), '#f9d447');
  assert.match($('meta[property="og:image"]').attr('content'), /korafabor-social\.png/);
  assert.equal($('[href*="koratv-logo"],[src*="koratv-logo"]').length, 0);
  assert.doesNotMatch($('script[type="application/ld+json"]').text(), /koratv-logo|koratv-social/);
  assert.match($('title').text(), /كورة فابور/);
});

test('red theme is scoped and leaves app assets, semantic status colors and streaming alone', () => {
  const css = fs.readFileSync(path.join(__dirname, '../assets/css/koratv-red-pages.css'), 'utf8');
  assert.match(css, /--primary-color: #ff354f/);
  assert.match(css, /rgba\(5, 5, 7, .72\)/);
  assert.match(css, /backdrop-filter: blur\(10px\)/);
  assert.match(css, /perspective\(1200px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(css, /\.app-promotion|\.showcase|\.live-badge|\.card-dot|\/api\/|url\(/);
  assert.doesNotMatch(css, /radial-gradient|letter-spacing:\s*-/);
});
