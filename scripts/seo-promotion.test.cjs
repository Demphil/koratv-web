const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('cheerio');
const { VERSION, HOME_TITLE, HOME_DESCRIPTION, HOME_HEADING } = require('./koratv-brand.cjs');
const root = path.resolve(__dirname, '..');

test('both pages keep the Njalla shield favicon and the same four footer columns', () => {
  const home = load(fs.readFileSync(path.join(root, 'index.html'), 'utf8'));
  const news = load(fs.readFileSync(path.join(root, 'news.html'), 'utf8'));
  for (const $ of [home, news]) {
    assert.equal($('link[rel="icon"]').attr('href'), '/assets/images/koratv-mark.svg?v=' + VERSION);
    assert.equal($('link[rel="icon"]').attr('type'), 'image/svg+xml');
    assert.equal($('.footer-extra-links[data-site-footer] .footer-widget').length, 4);
    assert.equal($('#current-year').length, 1);
  }
  const footerItems = $ => $('.footer-extra-links h3,.footer-extra-links a').toArray().map(node => $(node).text());
  assert.deepEqual(footerItems(news), footerItems(home));
  assert.ok(news('.footer-extra-links a[href^="/#"]').length > 0);
  const svg = fs.readFileSync(path.join(root, 'assets/images/koratv-mark.svg'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(svg, /M75 6 137 28 128 106 75 146 22 106 13 28Z/);
  assert.match(svg, /#ff354f/);
  assert.doesNotMatch(svg, /#76e4b6|#267a5d/);
});

test('home and news preserve the shield geometry with the red KoraTV identity', () => {
  for (const file of ['index.html', 'news.html']) {
    const $ = load(fs.readFileSync(path.join(root, file), 'utf8'));
    const logo = $('.header .logo img');
    assert.equal(logo.length, 1);
    assert.equal(logo.attr('src'), '/assets/images/koratv-logo.svg?v=' + VERSION);
    assert.equal(logo.attr('width'), '230');
    assert.equal(logo.attr('height'), '56');
    assert.match(logo.attr('alt'), /KoraTV/);
  }
  const svg = fs.readFileSync(path.join(root, 'assets/images/koratv-logo.svg'), 'utf8');
  assert.match(svg, /<title id="title">KoraTV<\/title>/);
  assert.match(svg, /id="shield"/);
  assert.match(svg, /id="scarlet"/);
});

test('homepage has one consistent brand graph, useful title and no competitor identities', () => {
  const $ = load(fs.readFileSync(path.join(root, 'index.html'), 'utf8'));
  assert.equal($('h1').length, 1);
  assert.equal($('title').text(), HOME_TITLE);
  assert.equal($('meta[name="description"]').attr('content'), HOME_DESCRIPTION);
  assert.equal($('h1').text(), HOME_HEADING);
  assert.match($('meta[name="robots"]').attr('content'), /max-snippet:-1/);
  assert.equal($('link[rel="canonical"]').attr('href'), 'https://koratv.click/');
  assert.equal($('script[type="application/ld+json"]').length, 1);
  const graph = JSON.parse($('script[type="application/ld+json"]').text())['@graph'];
  for (const type of ['WebSite', 'Organization']) {
    const nodes = graph.filter(node => node['@type'] === type);
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].name, 'koratv');
    assert.ok(nodes[0].alternateName.includes('كورة تي في'));
  }
  assert.doesNotMatch(JSON.stringify(graph), /koraylive|sirtv|4K UHD|foundingDate/);
});

test('app placement is a disclosed external promotion, not the publisher identity or a fake endorsement', () => {
  const $ = load(fs.readFileSync(path.join(root, 'index.html'), 'utf8'));
  const ad = $('aside.app-promotion');
  assert.equal(ad.length, 1);
  assert.ok(ad.is('[data-nosnippet][data-no-popunder]'));
  assert.equal(ad.find('.app-promotion-label').text(), 'إعلان');
  const link = ad.find('a');
  const target = new URL(link.attr('href'));
  assert.equal(target.origin, 'https://play.google.com');
  assert.equal(target.searchParams.get('id'), 'com.korascoreai.app');
  assert.equal(new URLSearchParams(target.searchParams.get('referrer')).get('utm_source'), 'koratv');
  assert.equal(link.attr('target'), '_blank');
  for (const value of ['sponsored', 'noopener', 'noreferrer']) assert.ok(link.attr('rel').split(/\s+/).includes(value));
  assert.ok(link.is('[data-no-popunder]'));
  assert.doesNotMatch(ad.text(), /تطبيقنا|بدون إعلانات|لا يُحجب|99%|Google Ads|إعلان ممول/);
  assert.equal(ad.find('img').attr('width'), '76');
  assert.equal(ad.find('img').attr('height'), '76');
  assert.ok(fs.statSync(path.join(root, ad.find('img').attr('src'))).size < 30000);
  assert.ok($('main').children().first().is('aside.app-promotion'));
});

test('SEO maintenance does not downgrade asset versions or overwrite ad and playback text', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/apply-seo.js'), 'utf8');
  assert.doesNotMatch(source, /matches\\\.js\\\?v=|matches\\\.css\\\?v=/);
  assert.doesNotMatch(source, /html\.replace\(\/مباريات اليوم بث مباشر/);
});

test('app display uses its own emerald and coral identity, real preview and official store badge', () => {
  const $ = load(fs.readFileSync(path.join(root, 'index.html'), 'utf8'));
  const ad = $('.app-promotion');
  assert.equal(ad.find('.app-promotion-name').text(), 'KoraScoreAi');
  assert.equal(ad.find('.app-promotion-name span').length, 3);
  assert.equal(ad.find('[data-showcase-frame]').length, 7);
  assert.equal(ad.find('[data-showcase-frame] img').first().attr('src'), '/assets/images/korascoreai-forecast-engine.webp');
  assert.equal(ad.find('.app-promotion-display').length, 1);
  assert.equal(ad.find('dialog,[data-showcase-expand],[data-full]').length, 0);
  assert.equal(ad.find('.app-promotion-link img').attr('src'), '/assets/images/google-play-badge.png');
  assert.equal(ad.find('.app-promotion-reel span').length, 3);
  const css = fs.readFileSync(path.join(root, 'assets/css/app-promotion.css'), 'utf8');
  assert.match(css, /#23be89/);
  assert.match(css, /#e94968/);
  assert.doesNotMatch(css, /#d9b86c/i);
  assert.match(css, /rotateY/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /max-width: 700px/);
  assert.match(css, /width: 218px; height: 258px/);
  assert.match(css, /width: 202px; height: 238px/);
  assert.match(css, /object-fit: contain/);
  assert.doesNotMatch(css, /showcase-dialog|calc\(\(100% - 45px\) \/ 6\)/);
  assert.equal($('link[rel="icon"]').attr('href'), '/assets/images/koratv-mark.svg?v=' + VERSION);
  for (const file of ['korascoreai-forecast-engine.webp', 'app-showcase/forecast-540.webp', 'google-play-badge.png'])
    assert.ok(fs.statSync(path.join(root, 'assets/images', file)).size < 100000);
  const icon = fs.readFileSync(path.join(root, 'favicon.ico'));
  assert.equal(icon.readUInt16LE(2), 1);
  assert.equal(icon.readUInt16LE(4), 1);
  assert.deepEqual(icon.subarray(22), fs.readFileSync(path.join(root, 'assets/images/koratv-favicon.png')));
  assert.deepEqual(icon, fs.readFileSync(path.join(root, 'assets/images/favicon.ico')));
});
