const DAY_MS = 86_400_000;
const LIMIT = 3_000;
// The weekly report reads the entire state with a 16 MiB buffer. Reserve
// space for the separate backlog, account history and the other fields.
const CACHE_TARGET_BYTES = 6 * 1024 * 1024;
const EMPTY_BYTES = Buffer.byteLength(JSON.stringify({ mediaEvidence: {} }, null, 2));
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const empty = values => Array.isArray(values) && values.length === 0;

// Retention is not authorization to use cached text. The collector still
// verifies the current item, asset identity, context and publication age.
function priority(id, row, analyzed, now, pendingIds) {
  const aiUntil = timestamp(row.aiFailure?.retryAt);
  const mediaUntil = timestamp(row.mediaRetryAt);
  // Preserve the longest active global circuit if too many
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

export function pruneMediaCache(cache, now, ttlDays, pendingIds = new Set(), privateWork = false) {
  const at = now instanceof Date ? now.getTime() : NaN;
  if (!cache || typeof cache !== 'object' || Array.isArray(cache) || !Number.isFinite(at)
      || !Number.isFinite(ttlDays) || ttlDays < 0) return {};
  const cutoff = at - ttlDays * DAY_MS;
  const entries = [];
  for (const [id, row] of Object.entries(cache)) {
    if (!id || !row || typeof row !== 'object' || Array.isArray(row)) continue;
    const analyzed = timestamp(row.analyzedAt);
    if (!(analyzed >= cutoff && analyzed <= at)) continue;
    const [tier, until] = priority(id, row, analyzed, at, pendingIds);
    entries.push({ id, row, analyzed, tier, until });
  }

  // Retain full records only. Sizing each nested record with the writer's
  // indentation slightly overcounts separators and includes UTF-8 bytes.
  // Active provider holds take precedence over the byte target.
  entries.sort((a, b) => a.analyzed - b.analyzed);
  const ranked = [...entries].sort((a, b) => a.tier - b.tier || a.until - b.until);
  const retained = new Set();
  let bytes = EMPTY_BYTES;
  for (let i = ranked.length - 1; i >= 0 && retained.size < LIMIT; i--) {
    const entry = ranked[i];
    const record = { mediaEvidence: { [entry.id]: entry.row } };
    const size = Buffer.byteLength(JSON.stringify(record, null, 2)) - EMPTY_BYTES;
    if (entry.tier < 2 && bytes + size > CACHE_TARGET_BYTES) continue;
    retained.add(entry);
    bytes += size;
  }
  // The byte target protects public readers. It must not evict an active
  // encrypted work receipt from the worker before it is reconciled.
  if (privateWork) for (const entry of entries) {
    if (pendingIds.has(entry.id) || entry.tier >= 2) retained.add(entry);
  }
  // Preserve oldest-first output order and the original last-in tie break.
  return Object.fromEntries(entries.filter(entry => retained.has(entry)).map(entry => [entry.id, entry.row]));
}
