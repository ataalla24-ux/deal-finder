const DAY_MS = 86_400_000;
const LIMIT = 600;
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const empty = values => Array.isArray(values) && values.length === 0;

// Retention is not authorization to use cached text. The collector still
// verifies the current item, asset identity, context and publication age.
function priority(id, row, analyzed, now, pendingIds) {
  const aiUntil = timestamp(row.aiFailure?.retryAt);
  const mediaUntil = timestamp(row.mediaRetryAt);
  // Preserve the longest active global circuit even if more than 600
  // individual entries claim a hold. Never extend a provider's deadline.
  if (aiUntil > now && row.aiFailure.haltBatch === true) return [3, aiUntil];
  if (aiUntil > now || mediaUntil > now) return [2, Math.max(aiUntil || 0, mediaUntil || 0)];

  if (pendingIds instanceof Set && pendingIds.has(id) && row.aiPending === true
    && !row.ai && !row.aiError && !row.aiFailure && !row.mediaRetryAt
    && !row.awaitingVerification && !row.retryableFailure
    && empty(row.errors) && empty(row.warnings)
    && typeof row.ocrText === 'string' && /[^\s\u0000-\u001F\u007F]/.test(row.ocrText)
    && typeof row.contentKey === 'string' && /^[a-f0-9]{64}$/.test(row.contentKey)) {
    // Older entries predate a separate OCR timestamp. An explicit but
    // invalid OCR date must never fall back to a later model attempt.
    const captured = Object.hasOwn(row, 'ocrAnalyzedAt') ? timestamp(row.ocrAnalyzedAt) : analyzed;
    if (captured >= now - DAY_MS && captured <= analyzed) return [1, captured];
  }
  return [0, analyzed];
}

export function pruneMediaCache(cache, now, ttlDays, pendingIds = new Set()) {
  const at = now instanceof Date ? now.getTime() : NaN;
  if (!cache || typeof cache !== 'object' || Array.isArray(cache) || !Number.isFinite(at)
      || !Number.isFinite(ttlDays) || ttlDays < 0) return {};
  const cutoff = at - ttlDays * DAY_MS;
  const entries = [];
  for (const [id, row] of Object.entries(cache)) {
    if (!id || !row || typeof row !== 'object' || Array.isArray(row)) continue;
    const analyzed = timestamp(row.analyzedAt);
    if (!(analyzed >= cutoff && analyzed <= at)) continue;
    entries.push({ id, row, analyzed });
  }

  // Keep the previous oldest-first order and tie behavior. Priority changes
  // only which entries are evicted, never their payload or their timestamps.
  entries.sort((a, b) => a.analyzed - b.analyzed);
  if (entries.length > LIMIT) {
    for (const entry of entries) {
      [entry.tier, entry.until] = priority(entry.id, entry.row, entry.analyzed, at, pendingIds);
    }
    const retained = new Set([...entries].sort((a, b) => a.tier - b.tier || a.until - b.until).slice(-LIMIT));
    return Object.fromEntries(entries.filter(entry => retained.has(entry)).map(entry => [entry.id, entry.row]));
  }
  return Object.fromEntries(entries.map(entry => [entry.id, entry.row]));
}
