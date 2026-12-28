import { createMerchantSlackEntry } from './merchant-slack-outbox.js';

// A new field on a receipt is private unless explicitly selected here.
// Use the same projection for first submission, retries and every public feed.
const draftFields = ['packageId', 'restaurantName', 'dealTitle', 'description',
  'offerValidityText', 'oldPrice', 'dealPrice', 'address', 'ctaURL'];
const publicFields = [...draftFields, 'id', 'status', 'packageName', 'category', 'createdAt', 'startsAt', 'endsAt'];
export function publicCampaign(row) {
  return Object.fromEntries(publicFields.filter(key => ['string','number'].includes(typeof row[key]))
    .map(key => [key, row[key]]));
}

const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  byte => byte.toString(16).padStart(2, '0')).join('');

export async function purchaseIdentity(provider, transaction) {
  const identity = provider === 'stripe' ? transaction.stripeSessionId
    : provider === 'android' ? transaction.googlePlayPurchaseToken : transaction.transactionId;
  if (!identity || !['ios','android','stripe'].includes(provider)) throw Error('Verified purchase identity missing');
  return 'paid:receipt:' + await hash(provider + ':' + identity);
}

const feedKey = campaign => 'active:' + String(campaign.endsAt).padStart(15,'0') + ':' + campaign.id;
const active = (c, now) => c?.id && !c.hiddenAt && c.endsAt > now && (!c.startsAt || c.startsAt <= now);

export async function indexCampaign(tx, campaign, sourceKey) {
  await tx.put(feedKey(campaign), publicCampaign(campaign));
  if (sourceKey) await tx.put('active-promo:' + campaign.id, sourceKey);
}
export async function removeCampaign(tx, campaign) {
  await tx.delete(feedKey(campaign));
  // Keep the reverse pointer for idempotent moderation of hidden receipts.
}

export async function removeExpiredCampaigns(storage, now = Date.now()) {
  await storage.transaction(async tx => {
    const rows = await tx.list({ prefix: 'active:', limit: 100 });
    for (const [key, row] of rows) {
      if (row.endsAt > now) break;
      await tx.delete(key);
      if (row.status === 'sponsored') await tx.delete('active-promo:' + row.id);
    }
    const receipts = await tx.list({ prefix:'paid:compact:', limit:100 });
    for (const [key, {receiptKey, after}] of receipts) {
      if (after > now) break;
      const receipt = await tx.get(receiptKey);
      if (receipt) {
        const {id, provider, purchasedAt, packageId, createdAt, endsAt, draftHash} = receipt;
        // Never free a paid identity. A retried Stripe session can outlive
        // both its advertisement and the private checkout support record.
        await tx.put(receiptKey, { id, provider, purchasedAt, packageId, createdAt, endsAt, draftHash, status:'paid' });
      }
      await tx.delete(key);
    }
  });
}

const draftDigest = row => hash(JSON.stringify(draftFields.map(field => row[field] || '')));
async function putReceipt(tx, receiptKey, row, provider, purchasedAt, draftHash) {
  // Native receipts can be resubmitted within 30 days. Stripe checkout
  // records last 90 days. Afterwards keep only a compact replay guard.
  const after = Date.now() + (provider === 'stripe' ? 90 : 35) * 86400000;
  await tx.put(receiptKey, { ...publicCampaign(row), provider, purchasedAt:purchasedAt || row.createdAt, draftHash });
  await tx.put('paid:compact:' + String(after).padStart(15,'0') + ':' + row.id, {receiptKey, after});
}
export async function savePaidCampaign(storage, { receiptKey, campaign, provider, legacy, purchasedAt }) {
  // The issuer was verified by the Worker. No contact data or payment
  // credentials enter this ledger. Duplicate checks outlive ad expiry.
  if (!/^paid:receipt:[a-f0-9]{64}$/.test(receiptKey) ||
      !['ios','android','stripe'].includes(provider) || campaign.status !== 'paid') throw Error('Invalid receipt');
  const saved = publicCampaign(campaign);
  const draftHash = await draftDigest(saved);
  const legacyHash = legacy && await draftDigest(legacy);
  const entry = await createMerchantSlackEntry({...saved, platform: provider === 'stripe' ? 'web' : provider, paymentProvider: provider});
  return storage.transaction(async tx => {
    let existing = await tx.get(receiptKey);
    // The caller checked the old KV receipt against the issuer identity.
    if (!existing && legacy?.id && legacy.status === 'paid') {
      existing = {...publicCampaign(legacy), draftHash:legacyHash};
      await putReceipt(tx, receiptKey, existing, provider, purchasedAt, legacyHash);
      if (active(existing, Date.now())) await indexCampaign(tx, existing);
    }
    if (existing) {
      if (existing.draftHash !== draftHash) return { ok:false, duplicate:true, code:'campaign_draft_conflict',
        error:'Dieser Kauf gehört zu einer anderen Anzeige. Dein neuer Entwurf wurde nicht eingereicht.',
        campaign:publicCampaign(existing) };
      return { ok:true, duplicate:true, campaign:publicCampaign(existing) };
    }
    await putReceipt(tx, receiptKey, saved, provider, purchasedAt, draftHash);
    await indexCampaign(tx, saved);
    await tx.put('slack:pending:' + saved.id, entry);
    return { ok:true, duplicate:false, campaign:saved };
  });
}

// Read legacy KV only. Discover purchases even if an old concurrent writer
// dropped their ID from campaign:index. No migration may enqueue a fresh send.
export async function importPaid(storage, row, now = Date.now()) {
  if (row?.status !== 'paid' || !row.id || row.appStoreEnvironment === 'Sandbox') return;
  const provider = row.stripeSessionId ? 'stripe' : row.googlePlayPurchaseToken ? 'android' : 'ios';
  const key = row.transactionId || row.stripeSessionId || row.googlePlayPurchaseToken
    ? await purchaseIdentity(provider, row) : null;
  const draftHash = key && await draftDigest(row);
  await storage.transaction(async tx => {
    if (key && await tx.get(key)) return;
    if (key) await putReceipt(tx, key, row, provider, row.appStorePurchaseDate, draftHash);
    if (active(row, now)) await indexCampaign(tx, row);
  });
}

// Bulk-read the old 50-ID index plus one page of unindexed records per
// request. This covers lost index updates and rows displaced by newer ads.
// A full KV scan is also regularly retried by the Slack-recovery cron.
async function importBatch(storage, kv, keys) {
  if (!keys.length) return true;
  const records = await kv.get(keys, 'json');
  if (!(records instanceof Map)) throw Error('KV bulk read unavailable');
  let complete = true;
  for (const key of keys) {
    // Explicit null means an expired/missing KV entry. An absent key
    // indicates an incomplete batch: never advance that cursor.
    if (!records.has(key)) { complete = false; continue; }
    await importPaid(storage, records.get(key));
  }
  return complete;
}

export async function importLegacyPaid(storage, kv) {
  if (!kv?.get) return true;
  const ids = await kv.get('campaign:index', 'json');
  const keys = Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string').slice(0, 50)
    .map(id => 'campaign:' + id))] : [];
  const fingerprint = JSON.stringify(keys);
  const marker = 'migration:paid:index';
  if (keys.length && await storage.get(marker) !== fingerprint) {
    if (!await importBatch(storage, kv, keys)) return false;
    await storage.put(marker, fingerprint);
  }
  const scanKey = 'migration:paid:scan';
  const scan = await storage.get(scanKey);
  if (!kv.list || scan?.done) return true;
  const page = await kv.list({ prefix:'campaign:', limit:50, ...(scan?.cursor ? {cursor:scan.cursor} : {}) });
  const unindexed = page.keys.map(item => item.name).filter(key => key !== 'campaign:index' && !keys.includes(key));
  if (!await importBatch(storage, kv, unindexed)) return false;
  if (!page.list_complete && !page.cursor) return false;
  await storage.transaction(async tx => {
    const current = await tx.get(scanKey);
    if (!current?.done && current?.cursor === scan?.cursor) {
      await tx.put(scanKey, page.list_complete ? {done:true} : {cursor:page.cursor});
    }
  });
  return page.list_complete;
}

async function ensurePromoIndex(storage) {
  // Existing one-time records must stay intact. Backfill once in bounded
  // transactions. New redemptions and hides maintain the index synchronously.
  for (const prefix of ['code:', 'redemption:']) {
    const key = 'migration:active:' + prefix;
    let done = false;
    while (!done) {
      done = await storage.transaction(async tx => {
        const previous = await tx.get(key);
        if (previous?.done) return true;
        const batch = await tx.list({ prefix, limit:100, ...(previous?.after ? { startAfter:previous.after } : {}) });
        for (const [source, row] of batch) {
          if (active(row.campaign, Date.now())) await indexCampaign(tx, row.campaign, source);
        }
        const complete = batch.size < 100;
        await tx.put(key, complete ? { done:true } : { after:[...batch.keys()].at(-1) });
        return complete;
      });
    }
  }
}

export async function activeCampaigns(storage, kv) {
  await importLegacyPaid(storage, kv);
  await ensurePromoIndex(storage);
  const now = Date.now();
  const records = await storage.list({ prefix:'active:', startAfter:'active:' + String(now).padStart(15, '0') + ':~' });
  return [...records.values()].filter(row => active(row, now)).map(publicCampaign);
}

export async function promoSource(storage, id) {
  await ensurePromoIndex(storage);
  return storage.get('active-promo:' + id);
}
