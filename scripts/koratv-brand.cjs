const fs = require('node:fs');
const path = require('node:path');
const { load } = require('cheerio');
const VERSION = '20261129-red1';
const HOME_TITLE = 'بث مباشر مباريات اليوم | كورة تي في KoraTV';
const HOME_HEADING = 'كورة تي في | بث مباشر مباريات اليوم';
const HOME_DESCRIPTION = 'شاهد البث المباشر للمباريات المختارة على كورة تي في KoraTV، وتابع جدول مباريات اليوم والقنوات الناقلة والمواعيد والنتائج بتوقيت المغرب.';
const SITE = 'https://koratv.click';
const logo = '/assets/images/koratv-logo.svg?v=' + VERSION;
const social = SITE + '/assets/images/koratv-social.png?v=' + VERSION;

function brandHtml(html, route = '') {
  if (!/<html\b/i.test(html) || /^(?:google[a-f0-9]+|BingSiteAuth)\.html$/i.test(route)) return html;
  const $ = load(html);
  if ($('meta[http-equiv="refresh"]').length) return html;
  const canonical = $('link[rel="canonical"]').attr('href');
  if (canonical && new URL(canonical, SITE).origin !== SITE) return html;
  $('html').addClass('koratv-red-theme');
  $('link[href*="/assets/css/koratv-green-pages.css"],style[data-source="/assets/css/koratv-green-pages.css"],link[href*="/assets/css/koratv-red-pages.css"]').remove();
  $('head').append('<link rel="stylesheet" href="/assets/css/koratv-red-pages.css?v=' + VERSION + '">');
  const meta = (attribute, key, value) => {
    let element = $(`meta[${attribute}="${key}"]`);
    if (!element.length) element = $('<meta>').attr(attribute, key).appendTo('head');
    element.attr('content', value);
  };
  meta('name', 'theme-color', '#c91435');
  $('meta[name="keywords"]').remove();
  $('link[rel="icon"],link[rel="shortcut icon"]').remove();
  $('head').append('<link rel="icon" type="image/svg+xml" href="/assets/images/koratv-mark.svg?v=' + VERSION + '"><link rel="shortcut icon" href="/favicon.ico?v=' + VERSION + '">');
  $('link[rel="apple-touch-icon"]').remove();
  $('head').append('<link rel="apple-touch-icon" href="/assets/images/koratv-favicon.png?v=' + VERSION + '">');
  $('.header .logo img,.footer-logo img,.article-brand img').attr('src', logo).attr('alt', 'KoraTV - كورة تي في');
  $('link[rel="preload"][as="image"][href*="koratv-logo"]').attr('href', logo);
  $('.article-brand img').attr({ width: '165', height: '40' });
  const module = $('script[src*="/assets/js/app-showcase.js"]');
  if (module.length) module.attr('src', '/assets/js/app-showcase.js?v=' + VERSION);
  else $('head').append('<script type="module" src="/assets/js/app-showcase.js?v=' + VERSION + '"></script>');
  const home = route === 'index.html';
  if (home) {
    $('title').text(HOME_TITLE);
    $('.header-title').text(HOME_HEADING);
    meta('name', 'description', HOME_DESCRIPTION);
    meta('property', 'og:title', HOME_TITLE);
    meta('property', 'og:description', HOME_DESCRIPTION);
    meta('name', 'twitter:title', HOME_TITLE);
    meta('name', 'twitter:description', HOME_DESCRIPTION);
    $('.nav a[href="/"]').text('بث مباشر مباريات اليوم');
  }
  if (home || route === 'news.html' || !canonical?.includes('/news/')) {
    meta('property', 'og:image', social);
    meta('property', 'og:image:alt', 'كورة تي في KoraTV - بث مباشر مباريات اليوم');
    meta('property', 'og:image:width', '1200');
    meta('property', 'og:image:height', '630');
    meta('name', 'twitter:image', social);
    meta('name', 'twitter:card', 'summary_large_image');
  }
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    const schema = JSON.parse($(element).text());
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node['@type'] === 'Organization' && (node.url === SITE + '/' || node['@id'] === SITE + '/#organization'))
        node.logo = { '@type': 'ImageObject', url: SITE + logo };
      if (home && node['@type'] === 'WebPage') { node.name = HOME_TITLE; node.description = HOME_DESCRIPTION; }
      if (home && node['@type'] === 'WebSite') node.description = HOME_DESCRIPTION;
      for (const value of Object.values(node)) if (value && typeof value === 'object')
        Array.isArray(value) ? value.forEach(visit) : visit(value);
    };
    visit(schema);
    $(element).text(JSON.stringify(schema).replace(/</g, '\\u003c'));
  }
  return $.html();
}

function brandPublication(root, output) {
  if (fs.readFileSync(path.join(root, 'CNAME'), 'utf8').trim() !== 'koratv.click') return 0;
  let count = 0;
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'assets') walk(filename); }
      else if (entry.name.endsWith('.html')) {
        const route = path.relative(output, filename).split(path.sep).join('/');
        const source = fs.readFileSync(filename, 'utf8');
        const branded = brandHtml(source, route);
        if (branded !== source) { fs.writeFileSync(filename, branded); count++; }
      }
    }
  }
  walk(output);
  return count;
}
module.exports = { brandHtml, brandPublication, VERSION, HOME_TITLE, HOME_HEADING, HOME_DESCRIPTION };
if (require.main === module && process.argv.includes('--sources')) {
  const root = path.resolve(__dirname, '..');
  for (const file of ['index.html', 'news.html']) {
    const filename = path.join(root, file);
    fs.writeFileSync(filename, brandHtml(fs.readFileSync(filename, 'utf8'), file));
  }
}
