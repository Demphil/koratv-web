const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture({ prerendered = false, offline = false, bootstrap = false } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../assets/js/matches.js'), 'utf8');
  const loading = source.slice(source.indexOf('let renderRequest ='), source.indexOf('window.refreshLiveMatches ='));
  const renders = [];
  const context = vm.createContext({
    DOM: { featuredContainer: { querySelector: () => prerendered ? {} : null } },
    getCachedMatchSnapshot: () => ({ today: ['finished-only'], tomorrow: [] }),
    getInitialMatchSnapshot: () => ({ fromBootstrap: bootstrap, today: bootstrap ? ['live', 'upcoming', 'finished'] : ['finished-only'], tomorrow: [] }),
    getTodayMatches: async options => {
      if (offline && options.throwOnError) throw new Error('offline');
      return offline ? ['finished-only'] : ['live', 'upcoming', 'finished'];
    },
    getTomorrowMatches: async () => [],
    renderMatchCollections: (...rows) => renders.push(rows),
  });
  vm.runInContext(loading, context);
  return { context, renders };
}

test('partial browser cache never replaces an existing prerendered schedule', () => {
  const { context, renders } = fixture({ prerendered: true });
  assert.equal(context.renderCachedMatchesImmediately(), false);
  assert.equal(renders.length, 0);
});

test('embedded public data immediately hydrates the actual cards before the first network response', () => {
  const { context, renders } = fixture({ prerendered: true, bootstrap: true });
  assert.equal(context.renderCachedMatchesImmediately(), true);
  assert.deepEqual(Array.from(renders[0][0]), ['live', 'upcoming', 'finished']);
});

test('a slower older request cannot overwrite a completed newer refresh', async () => {
  const { context, renders } = fixture();
  let release;
  context.getTodayMatches = () => new Promise(resolve => { release = resolve; });
  const old = context.loadAndRenderMatches();
  context.getTodayMatches = async () => ['new-final'];
  await context.loadAndRenderMatches({ force: true });
  release(['old-live']); await old;
  assert.equal(renders.length, 1);
  assert.deepEqual(Array.from(renders[0][0]), ['new-final']);
});

test('a failed refresh preserves the visible schedule instead of rendering partial fallback data', async () => {
  const { context, renders } = fixture({ prerendered: true, offline: true });
  await assert.rejects(context.loadAndRenderMatches(), /offline/);
  assert.equal(renders.length, 0);
});

test('successful live feed replaces the schedule and empty initial pages can use cached results', async () => {
  const { context, renders } = fixture();
  assert.equal(context.renderCachedMatchesImmediately(), true);
  await context.loadAndRenderMatches();
  assert.deepEqual(Array.from(renders[1][0]), ['live', 'upcoming', 'finished']);
});
