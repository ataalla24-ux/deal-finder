const MERCHANT_SLACK_PENDING_PREFIX = 'slack:pending:';
const MERCHANT_SLACK_RECEIPT_PREFIX = 'slack:receipt:';
const MERCHANT_SLACK_RETRY_MS = 15 * 60 * 1000;
// Covers auth (7s), two history pages (14s), and the post (10s) with margin.
const MERCHANT_SLACK_LEASE_MS = 90 * 1000;
const MERCHANT_SLACK_UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const merchantSlackText = value => String(value ?? '').trim();
const merchantSlackJson = (value, status = 200) => Response.json(value, {status});
const merchantSlackDigest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

function merchantSlackSnapshot(campaign) {
  if (!MERCHANT_SLACK_UUID.test(campaign?.id || '') || !['paid', 'sponsored'].includes(campaign.status)) throw Error('Invalid saved Business campaign');
  // Store only the notification fields, never contact/payment credentials.
  const fields = ['id', 'status', 'packageName', 'packageId', 'restaurantName', 'dealTitle', 'description', 'address',
    'oldPrice', 'dealPrice', 'offerValidityText', 'ctaURL', 'paymentProvider', 'platform'];
  return {...Object.fromEntries(fields.map(field => [field, merchantSlackText(campaign[field])])),
    endsAt: Number.isFinite(Number(campaign.endsAt)) ? Number(campaign.endsAt) : 0};
}

export async function createMerchantSlackEntry(campaign, now = Date.now()) {
  const saved = merchantSlackSnapshot(campaign);
  return {version: 1, id: saved.id, campaign: saved, inputHash: await merchantSlackDigest(JSON.stringify(saved)),
    status: 'pending', queuedAt: now, attempts: 0, nextAttemptAt: 0};
}

export async function ensureMerchantSlackEntry(storage, campaign, {existingOnly = false} = {}) {
  const entry = await createMerchantSlackEntry(campaign);
  return storage.transaction(async txn => {
    const receipt = await txn.get(MERCHANT_SLACK_RECEIPT_PREFIX + entry.id);
    if (receipt) return {status: receipt.inputHash === entry.inputHash ? 'delivered' : 'conflict', receipt};
    const existing = await txn.get(MERCHANT_SLACK_PENDING_PREFIX + entry.id);
    if (existing) return {status: existing.inputHash === entry.inputHash ? existing.status : 'conflict'};
    if (existingOnly) return {status: 'legacy-untracked'};
    await txn.put(MERCHANT_SLACK_PENDING_PREFIX + entry.id, entry);
    return {status: 'pending'};
  });
}

function merchantSlackTransport(env) {
  if (merchantSlackText(env.SLACK_BOT_TOKEN) && merchantSlackText(env.SLACK_CHANNEL_ID)) return 'bot';
  try { if (['https:', 'http:'].includes(new URL(merchantSlackText(env.SLACK_WEBHOOK_URL)).protocol)) return 'webhook'; } catch {}
  return '';
}

function merchantSlackPayload(campaign) {
  const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const lines = [
    `Paket: ${campaign.packageName || campaign.packageId}`, `Anbieter: ${campaign.restaurantName}`, `Deal: ${campaign.dealTitle}`,
    campaign.description && `Details und Bedingungen: ${campaign.description}`, campaign.address && `Ort: ${campaign.address}`,
    campaign.oldPrice && `Normalpreis: ${campaign.oldPrice}`, campaign.dealPrice && `Angebotspreis: ${campaign.dealPrice}`,
    campaign.offerValidityText && `Angebotszeitraum: ${campaign.offerValidityText}`, campaign.ctaURL && `Link: ${campaign.ctaURL}`,
    campaign.endsAt && `Sichtbar bis: ${new Date(campaign.endsAt).toISOString()}`,
    `Quelle: ${campaign.paymentProvider || campaign.platform || 'unknown'}`,
  ].filter(Boolean);
  const sections = [];
  for (const value of lines) {
    // A long CTA can expand to over 3000 characters after escaping.
    // Split only at Unicode character boundaries, never inside an entity.
    let line = '* ';
    for (const char of value) {
      const encoded = escape(char);
      if (line.length + encoded.length > 2800) {
        sections.push(line);
        line = '';
      }
      line += encoded;
    }
    const previous = sections.at(-1);
    if (previous && previous.length + line.length + 1 <= 2800) sections[sections.length - 1] += '\n' + line;
    else sections.push(line);
  }
  const heading = campaign.paymentProvider === 'promo' ? 'BUSINESS-EINREICHUNG: Promo-Code eingelöst' : 'BUSINESS-EINREICHUNG: Bezahlt';
  return {text: `${heading}: ${escape(campaign.restaurantName)} - ${escape(campaign.dealTitle)}`,
    unfurl_links: false, unfurl_media: false, attachments: [{color: '#DC2626', blocks: [
      {type: 'header', text: {type: 'plain_text', text: heading}},
      ...sections.map(value => ({type: 'section', text: {type: 'mrkdwn', text: value}})),
    ]}]};
}

async function merchantSlackReconcileBot(row, env, request) {
  const headers = {authorization: `Bearer ${merchantSlackText(env.SLACK_BOT_TOKEN)}`};
  const get = async url => {
    const response = await request(url, {method: 'GET', redirect: 'manual', headers, signal: AbortSignal.timeout(7000)});
    const body = await response.json();
    if (!response.ok || body?.ok !== true) throw Error('Slack reconciliation unavailable');
    return body;
  };
  try {
    const identity = await get('https://slack.com/api/auth.test');
    if (!identity.bot_id && !identity.user_id) return {readSucceeded: false};
    let cursor = row.reconciliationCursor || '';
    for (let page = 0; page < 2; page++) {
      const params = new URLSearchParams({channel: row.targetChannel || merchantSlackText(env.SLACK_CHANNEL_ID),
        oldest: String(Math.max(0, Math.floor(row.queuedAt / 1000) - 60)),
        ...(row.reconciliationLatest ? {latest: row.reconciliationLatest} : {}),
        inclusive: 'true', limit: '100', include_all_metadata: 'true',
        ...(cursor ? {cursor} : {})});
      const history = await get(`https://slack.com/api/conversations.history?${params}`);
      if (!Array.isArray(history.messages)) return {readSucceeded: false};
      const found = history.messages.find(message => {
        const own = identity.bot_id && message.bot_id === identity.bot_id || identity.user_id && message.user === identity.user_id;
        const metadata = message.metadata;
        return own && !(identity.bot_id && message.bot_id && message.bot_id !== identity.bot_id)
          && typeof message.ts === 'string' && /^\d+\.\d+$/.test(message.ts)
          && message.client_msg_id === row.id && metadata?.event_type === 'freefinder_business_submission'
          && metadata.event_payload?.campaignId === row.id && metadata.event_payload?.inputHash === row.inputHash;
      });
      if (found) return {readSucceeded: true, slackTs: found.ts};
      cursor = merchantSlackText(history.response_metadata?.next_cursor);
      if (!cursor) return {readSucceeded: history.has_more !== true};
    }
    return {readSucceeded: false, incomplete: true, nextCursor: cursor};
  } catch { return {readSucceeded: false}; }
}

export async function deliverMerchantSlackEntry(storage, env, id, {now = Date.now(), request = fetch} = {}) {
  if (!MERCHANT_SLACK_UUID.test(id || '')) throw Error('Invalid notification id');
  const selected = merchantSlackTransport(env);
  const claim = await storage.transaction(async txn => {
    const receipt = await txn.get(MERCHANT_SLACK_RECEIPT_PREFIX + id);
    if (receipt) return {status: 'delivered', receipt};
    const row = await txn.get(MERCHANT_SLACK_PENDING_PREFIX + id);
    if (!row) return {status: 'absent'};
    if (row.status === 'uncertain') return {status: 'uncertain'};
    if (['inflight', 'reconciling'].includes(row.status) && row.leaseUntil > now) return {status: 'inflight'};
    // A webhook has no idempotency key. After an ambiguous send, retain the
    // evidence for reconciliation instead of blindly duplicating the message.
    if (row.status === 'inflight' && row.transport === 'webhook') {
      await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, {...row, status: 'uncertain', reason: 'webhook-ack-unconfirmed'});
      return {status: 'uncertain'};
    }
    if (row.nextAttemptAt > now) return {status: 'pending'};
    if (!selected) {
      await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, {...row, status: 'pending', reason: 'slack-not-configured', nextAttemptAt: now + MERCHANT_SLACK_RETRY_MS});
      return {status: 'pending'};
    }
    const needsReconciliation = selected === 'bot' && (row.needsReconciliation || ['inflight', 'reconciling'].includes(row.status));
    const next = {...row, status: needsReconciliation ? 'reconciling' : 'inflight', transport: selected,
      targetChannel: selected === 'bot' ? (needsReconciliation && row.targetChannel || merchantSlackText(env.SLACK_CHANNEL_ID)) : '',
      ...(needsReconciliation ? {reconciliationLatest: row.reconciliationLatest || String(now / 1000)} : {}),
      leaseUntil: now + MERCHANT_SLACK_LEASE_MS,
      attempts: row.attempts + 1, attemptId: crypto.randomUUID()};
    await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, next);
    return {status: 'claimed', row: next};
  });
  if (claim.status !== 'claimed') return claim;
  const row = claim.row;
  let accepted = false, ambiguous = false, reason = 'slack-rejected', slackTs = '', retryAt = now + MERCHANT_SLACK_RETRY_MS;
  if (row.status === 'reconciling') {
    const prior = await merchantSlackReconcileBot(row, env, request);
    if (prior.slackTs) { accepted = true; slackTs = prior.slackTs; }
    else if (prior.incomplete) {
      return storage.transaction(async txn => {
        const current = await txn.get(MERCHANT_SLACK_PENDING_PREFIX + id);
        if (current?.attemptId !== row.attemptId) return {status: current?.status || 'absent'};
        await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, {...current, status: 'pending', needsReconciliation: true,
          reconciliationCursor: prior.nextCursor, reason: 'slack-reconciliation-incomplete', nextAttemptAt: retryAt});
        return {status: 'pending', reason: 'slack-reconciliation-incomplete'};
      });
    }
    else if (!prior.readSucceeded && (row.reconciliationFailures || 0) < 2) {
      return storage.transaction(async txn => {
        const current = await txn.get(MERCHANT_SLACK_PENDING_PREFIX + id);
        if (current?.attemptId !== row.attemptId) return {status: current?.status || 'absent'};
        await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, {...current, status: 'pending', needsReconciliation: true,
          reconciliationFailures: (current.reconciliationFailures || 0) + 1, reason: 'slack-reconciliation-unavailable', nextAttemptAt: retryAt});
        return {status: 'pending', reason: 'slack-reconciliation-unavailable'};
      });
    }
    // Missing history permissions must not permanently prevent an intake.
    // After two read-only backoffs, retry the same client_msg_id. Slack cannot
    // promise unlimited exactly-once delivery after an ambiguous acceptance.
  }
  if (!accepted) {
  const validClaim = await storage.transaction(async txn => {
    const current = await txn.get(MERCHANT_SLACK_PENDING_PREFIX + id);
    if (current?.attemptId !== row.attemptId) return false;
    row.targetChannel = row.transport === 'bot' ? merchantSlackText(env.SLACK_CHANNEL_ID) : '';
    await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, {...current, status: 'inflight', targetChannel: row.targetChannel,
      reconciliationCursor: '', reconciliationLatest: '', reconciliationFailures: 0});
    return true;
  });
  if (!validClaim) return {status: 'inflight'};
  try {
    const response = await request(row.transport === 'bot' ? 'https://slack.com/api/chat.postMessage' : merchantSlackText(env.SLACK_WEBHOOK_URL), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: {'content-type': 'application/json', ...(row.transport === 'bot' ? {authorization: `Bearer ${merchantSlackText(env.SLACK_BOT_TOKEN)}`} : {})},
      body: JSON.stringify({...merchantSlackPayload(row.campaign), ...(row.transport === 'bot'
        ? {channel: merchantSlackText(env.SLACK_CHANNEL_ID), client_msg_id: row.id,
          metadata: {event_type: 'freefinder_business_submission', event_payload: {campaignId: row.id, inputHash: row.inputHash}}} : {})}),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      if (Number.isFinite(seconds) && seconds > 0) retryAt = now + Math.max(MERCHANT_SLACK_RETRY_MS, Math.min(86400, seconds) * 1000);
      reason = 'slack-rate-limited';
    } else if (row.transport === 'bot') {
      const body = await response.json().catch(() => null);
      accepted = response.ok && body?.ok === true && typeof body.ts === 'string' && /^\d+\.\d+$/.test(body.ts);
      if (accepted) slackTs = body.ts;
      ambiguous = !accepted && (response.status >= 500 || body?.ok === true || !body
        || ['internal_error', 'fatal_error'].includes(body?.error));
      reason = response.ok && body?.ok === true ? 'slack-ack-incomplete' : 'slack-rejected';
    } else {
      accepted = response.ok && (await response.text()).trim() === 'ok';
      ambiguous = !accepted && (response.status >= 500 || response.ok);
      reason = ambiguous ? 'webhook-ack-unconfirmed' : 'slack-rejected';
    }
  } catch {
    ambiguous = true;
    reason = row.transport === 'webhook' ? 'webhook-send-unconfirmed' : 'slack-send-unconfirmed';
  }
  }
  return storage.transaction(async txn => {
    const current = await txn.get(MERCHANT_SLACK_PENDING_PREFIX + id);
    const receipt = await txn.get(MERCHANT_SLACK_RECEIPT_PREFIX + id);
    if (receipt) return {status: 'delivered', receipt};
    if (current?.attemptId !== row.attemptId) return {status: current?.status || 'absent'};
    if (accepted) {
      const receipt = {version: 1, id, inputHash: row.inputHash, transport: row.transport, acceptedAt: now,
        ...(slackTs ? {slackTs, clientMessageId: row.id, channel: row.targetChannel} : {})};
      await txn.put(MERCHANT_SLACK_RECEIPT_PREFIX + id, receipt);
      await txn.delete(MERCHANT_SLACK_PENDING_PREFIX + id);
      return {status: 'delivered', receipt};
    }
    const {leaseUntil, ...pending} = current;
    const status = ambiguous && row.transport === 'webhook' ? 'uncertain' : 'pending';
    await txn.put(MERCHANT_SLACK_PENDING_PREFIX + id, {...pending, status, reason, nextAttemptAt: retryAt,
      ...(ambiguous && row.transport === 'bot' ? {needsReconciliation: true} : {})});
    return {status, reason};
  });
}

async function merchantSlackRecoverPaidCampaigns(storage, env, importPaid) {
  if (!env.MERCHANT_CAMPAIGNS?.list) return 0;
  const cursor = await storage.get('slack:paid-scan-cursor');
  const page = await env.MERCHANT_CAMPAIGNS.list({prefix: 'campaign:', limit: 25, ...(cursor ? {cursor} : {})});
  let failed = 0;
  for (const key of page.keys || []) {
    try {
      const campaign = await env.MERCHANT_CAMPAIGNS.get(key.name, 'json');
      if (campaign?.appStoreEnvironment === 'Sandbox') continue;
      if (importPaid) await importPaid(storage, campaign);
      if (campaign?.slackNotificationRequired === true) await ensureMerchantSlackEntry(storage, campaign);
    } catch { failed++; }
  }
  if (!page.list_complete && page.cursor) await storage.put('slack:paid-scan-cursor', page.cursor);
  else await storage.delete('slack:paid-scan-cursor');
  return failed;
}

export async function handleMerchantSlackOutbox(request, storage, env, importPaid) {
  const route = new URL(request.url).pathname;
  if (request.method !== 'POST') return merchantSlackJson({ok: false}, 405);
  if (route === '/slack/notify') {
    const {campaign, existingOnly} = await request.json();
    const queued = await ensureMerchantSlackEntry(storage, campaign, {existingOnly: existingOnly === true});
    if (['conflict', 'legacy-untracked'].includes(queued.status)) return merchantSlackJson(queued);
    return merchantSlackJson(await deliverMerchantSlackEntry(storage, env, campaign.id));
  }
  if (route !== '/slack/retry') return merchantSlackJson({ok: false}, 404);
  // Reconstruct a paid save/enqueue interruption from its original saved row;
  // legacy campaigns without the marker are never retroactively announced.
  let recoveryFailed = false;
  try { recoveryFailed = await merchantSlackRecoverPaidCampaigns(storage, env, importPaid) > 0; } catch { recoveryFailed = true; }
  const cursor = await storage.get('slack:pending-scan-cursor');
  const entries = await storage.list({prefix: MERCHANT_SLACK_PENDING_PREFIX, limit: 100, ...(cursor ? {startAfter: cursor} : {})});
  const counts = {}; let attempted = 0, last = '';
  for (const [key, row] of entries) {
    last = key;
    try {
      if (row.status === 'uncertain' || row.nextAttemptAt > Date.now()) continue;
      const result = await deliverMerchantSlackEntry(storage, env, row.id);
      counts[result.status] = (counts[result.status] || 0) + 1;
    } catch { counts.failed = (counts.failed || 0) + 1; }
    if (++attempted >= 10) break;
  }
  if (last && (attempted >= 10 || entries.size === 100)) await storage.put('slack:pending-scan-cursor', last);
  else await storage.delete('slack:pending-scan-cursor');
  return merchantSlackJson({ok: true, counts, recoveryFailed});
}

const merchantSlackLedger = env => env.MERCHANT_PROMOS?.get(env.MERCHANT_PROMOS.idFromName('merchant-promos-v1'));
export async function queueMerchantSlackNotification(env, campaign, {existingOnly = false} = {}) {
  const target = merchantSlackLedger(env);
  if (!target) return {status: 'pending', reason: 'outbox-unavailable'};
  const response = await target.fetch(new Request('https://promo.internal/slack/notify', {method: 'POST',
    headers: {'content-type': 'application/json'}, body: JSON.stringify({campaign: merchantSlackSnapshot(campaign), existingOnly})}));
  if (!response.ok) throw Error('Business Slack outbox unavailable');
  return response.json();
}
export async function retryMerchantSlackNotifications(env) {
  const target = merchantSlackLedger(env);
  if (!target) return;
  const response = await target.fetch(new Request('https://promo.internal/slack/retry', {method: 'POST'}));
  if (!response.ok) throw Error('Business Slack retry unavailable');
  return response.json();
}
