import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function checkRemovalIntent({ env = process.env, fetchImpl = fetch } = {}) {
  const requestId = env.DEAL_REMOVAL_REQUEST_ID || '';
  if (!requestId) return { active: true, reason: 'legacy-manual-action' };
  if (!/^[a-f0-9-]{36}$/i.test(requestId)) throw Error('Invalid removal request ID');
  if (!env.COMMUNITY_SYNC_TOKEN) throw Error('Removal intent verification credential missing');
  if (['DEAL_MODERATION_IDS', 'DEAL_MODERATION_URLS', 'DEAL_MODERATION_PROVIDER', 'DEAL_MODERATION_TEXT']
    .some(key => String(env[key] || '').trim())) throw Error('Saved removals require exact single targets');
  const endpoint = new URL('https://freefinder-referrals.freefinder-stefan.workers.dev/api/deals/admin/removal-intent');
  endpoint.searchParams.set('request_id', requestId);
  const response = await fetchImpl(endpoint, {
    headers: { authorization: `Bearer ${env.COMMUNITY_SYNC_TOKEN}`, 'cache-control': 'no-store' },
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error(`Removal intent verification failed (${response.status})`);
  const intent = await response.json();
  if (typeof intent.active !== 'boolean') throw Error('Invalid removal intent response');
  if (intent.active) {
    if (intent.requestId !== requestId || intent.dealId !== (env.DEAL_MODERATION_ID || '')
      || intent.dealUrl !== (env.DEAL_MODERATION_URL || '')) throw Error('Removal intent target mismatch');
  } else if (!['superseded', 'completed', 'cancelled'].includes(intent.reason)) {
    // Missing/temporarily invisible KV is not authorization to discard an action.
    throw Error('Removal intent cannot yet be verified');
  }
  return intent;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await checkRemovalIntent();
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `active=${result.active}\n`);
    if (!result.active && process.argv.includes('--require-active')) throw Error('Removal intent is no longer active; publication stopped');
    console.log(result.active ? 'Removal intent verified.' : 'Removal already completed or superseded; no change.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
