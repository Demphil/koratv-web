import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { sourceMatchState } from '../shared/match-lifecycle.mjs';

const execute = promisify(execFile);
const run = (command, args, options = {}) => execute(command, args, { timeout: 120000, maxBuffer: 2 * 1024 * 1024, ...options });
const log = value => console.log(JSON.stringify(value));
export const FEED_INTERVAL_MS = 60000;
export const FEED_CYCLES = 26;

export async function retryPublication(publish, { sleep = delay, attempts = 4 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await publish(); }
    catch (error) {
      if (attempt >= attempts) throw error;
      log({ event: 'kooora_publication_retry', attempt });
      await sleep(attempt * 10000);
    }
  }
}

export function hasActiveCoverage(body, now = Date.now()) {
  return (body?.matches || []).some(row => {
    const kickoff = Date.parse(row.kickoff_time), state = sourceMatchState(row.payload);
    if (!Number.isFinite(kickoff) || kickoff < now - 8 * 3600000 || kickoff > now + 90 * 60000) return false;
    // Keep refreshing a started fixture until the source confirms its outcome.
    return !['ended', 'unavailable'].includes(state);
  });
}

export function continuationDeadline(value, now = Date.now()) {
  if (!value) return now + 8 * 3600000;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > now + 8 * 3600000 + 60000) throw Error('Invalid continuation deadline');
  return parsed <= now ? now + 8 * 3600000 : parsed;
}

export async function publishSnapshots({ directory, generatedDirectory, executeGit = run }) {
  const matches = await readFile(join(generatedDirectory, 'matches.json'));
  const catalog = await readFile(join(generatedDirectory, 'catalog.json'));
  const generatedAt = Date.parse(JSON.parse(matches).generatedAt);
  if (!Number.isFinite(generatedAt)) throw Error('Invalid generated feed');
  return retryPublication(async () => {
    await executeGit('git', ['-C', directory, 'fetch', '--depth=1', 'origin', 'public-match-feed']);
    await executeGit('git', ['-C', directory, 'checkout', '--detach', 'FETCH_HEAD']);
    const previous = JSON.parse(await readFile(join(directory, 'site-metadata/matches.json'), 'utf8'));
    if (Date.parse(previous.generatedAt) >= generatedAt) return { unchanged: true };
    await writeFile(join(directory, 'site-metadata/matches.json'), matches);
    await writeFile(join(directory, 'site-metadata/catalog.json'), catalog);
    await executeGit('git', ['-C', directory, 'add', 'site-metadata/matches.json', 'site-metadata/catalog.json']);
    await executeGit('git', ['-C', directory, 'commit', '-m', 'Update sanitized Kooora match feed']);
    await executeGit('git', ['-C', directory, 'push', 'origin', 'HEAD:public-match-feed']);
    return { generatedAt: new Date(generatedAt).toISOString() };
  });
}

export async function runFeedCycles({ collect, publish, snapshot, now = Date.now, sleep = delay,
  cycles = FEED_CYCLES, intervalMs = FEED_INTERVAL_MS, deadline = now() + 8 * 3600000, report = log } = {}) {
  let published = 0, active = true;
  const start = now();
  for (let cycle = 0; cycle < cycles && now() < deadline; cycle++) {
    if (cycle) await sleep(Math.max(0, start + cycle * intervalMs - now()));
    if (now() >= deadline) break;
    try {
      await collect();
      const result = await publish(); published++;
      report({ event: 'kooora_feed_cycle_published', cycle: cycle + 1, ...result });
    } catch { report({ event: 'kooora_feed_cycle_failed', cycle: cycle + 1, action: 'previous_feed_preserved' }); }
    try { active = hasActiveCoverage(await snapshot(), now()); } catch { active = true; }
    if (!active) break;
  }
  // Renew the bounded chain only after successful publication and while coverage is active.
  // Otherwise a morning chain can stop in the middle of an evening match when cron is delayed.
  const shouldContinue = active && published > 0;
  const nextDeadline = shouldContinue && now() >= deadline ? now() + 8 * 3600000 : deadline;
  return { published, continue: shouldContinue, deadline: new Date(nextDeadline).toISOString() };
}

export async function requestContinuation({ deadline, token, fetchImpl = fetch }) {
  if (!token) throw Error('Missing workflow token');
  const response = await fetchImpl('https://api.github.com/repos/Demphil/koratv-web/actions/workflows/collect-kooora-feed.yml/dispatches', {
    method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { continue_until: deadline } }),
  });
  await response.body?.cancel();
  if (response.status !== 204) throw Error('Workflow continuation unavailable');
}

async function main() {
  if (process.env.GITHUB_REPOSITORY !== 'Demphil/koratv-web' || !process.env.RUNNER_TEMP || !process.env.GITHUB_RUN_ID) throw Error('GitHub feed worker context required');
  const directory = join(process.env.RUNNER_TEMP, `kooora-feed-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`);
  const generatedDirectory = resolve('site-data/generated');
  const deadline = continuationDeadline(process.env.KOOORA_CONTINUE_UNTIL);
  await run('git', ['fetch', '--depth=1', 'origin', 'public-match-feed']);
  await run('git', ['worktree', 'add', '--detach', directory, 'FETCH_HEAD']);
  await run('git', ['config', 'user.name', 'github-actions[bot]']);
  await run('git', ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
  await mkdir(generatedDirectory, { recursive: true });
  await copyFile(join(directory, 'site-metadata/matches.json'), join(generatedDirectory, 'matches.json'));
  const result = await runFeedCycles({ deadline,
    collect: async () => {
      const output = await run(process.execPath, ['scripts/collect-kooora-public-feed.mjs']);
      if (output.stdout) process.stdout.write(output.stdout);
    },
    publish: () => publishSnapshots({ directory, generatedDirectory }),
    snapshot: async () => JSON.parse(await readFile(join(generatedDirectory, 'matches.json'), 'utf8')),
  });
  log({ event: 'kooora_feed_worker_complete', intervalSeconds: FEED_INTERVAL_MS / 1000, ...result });
  if (result.continue) {
    await retryPublication(() => requestContinuation({ deadline: result.deadline, token: process.env.GITHUB_TOKEN }));
    log({ event: 'kooora_feed_continuation_requested', until: result.deadline });
  }
  if (!result.published) throw Error('No feed cycle was published');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error(JSON.stringify({ event: 'kooora_feed_worker_failed' })); process.exitCode = 1; });
}
