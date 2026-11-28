import test from 'node:test';
import assert from 'node:assert/strict';
import { AD_NETWORK_SOURCE, readAdNetworkHealth } from './player-ad-health.mjs';
test('ad availability uses one bounded HEAD without executing scripts or following redirects', async () => {
  const calls = [];
  const result = await readAdNetworkHealth({ now: () => 123456, fetchImpl: async (url, options) => {
    calls.push({ url, options }); return new Response(null, { status: 200 });
  } });
  assert.deepEqual(result, { version: 1, source: AD_NETWORK_SOURCE, healthy: true, checkedAt: 123456 });
  assert.equal(calls.length, 1); assert.equal(calls[0].options.method, 'HEAD');
  assert.equal(calls[0].options.redirect, 'error');
});
test('an unavailable provider cannot attest that a visitor blocked a healthy network', async () => {
  for (const fetchImpl of [async () => new Response(null, { status: 503 }), async () => { throw Error('offline'); }]) {
    assert.equal((await readAdNetworkHealth({ fetchImpl })).healthy, false);
  }
});
