export const AD_NETWORK_SOURCE = 'https://quge5.com/88/tag.min.js';
export async function readAdNetworkHealth({ fetchImpl = fetch, now = Date.now } = {}) {
  let healthy = false;
  try {
    // Availability only: HEAD never executes the ad script or renders an impression.
    const response = await fetchImpl(AD_NETWORK_SOURCE, { method: 'HEAD', redirect: 'error',
      signal: AbortSignal.timeout(2500) });
    healthy = response.status === 200;
    await response.body?.cancel();
  } catch {}
  return { version: 1, source: AD_NETWORK_SOURCE, healthy, checkedAt: now() };
}
