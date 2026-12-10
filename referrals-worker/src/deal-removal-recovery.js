// Persist owner-authorized exact targets before dispatch. KV readback/cooldowns
// bound ambiguous retries; KV is not a distributed compare-and-swap primitive.
const PREFIX = 'deal:removal:intent:';
const ARCHIVE = 'deal:removal:archive:';
const CURSOR = 'deal:removal:cursor';
const PAGES_COOLDOWN = 'deal:removal:pages-build';
const INTERVAL = 15 * 60 * 1000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FILES = ['deals.json', 'deal-map-locations.json', 'deal-of-the-day.json', 'deal-of-the-week.json'];
const clean = (value, limit) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
const stamp = value => {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
};
const errorText = error => clean(error?.message || 'Removal recovery failed', 200);
const storage = env => {
  if (!env.REFERRAL_KV) throw new Error('Removal recovery storage missing');
  return env.REFERRAL_KV;
};

function normalizedRemoval(raw = {}) {
  const dealId = String(raw.dealId || '').trim();
  if (dealId && !/^[a-zA-Z0-9:_-]{1,256}$/.test(dealId)) throw new Error('Invalid removal deal ID');
  let dealUrl = '';
  if (raw.dealUrl) {
    const parsed = new URL(String(raw.dealUrl).trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid removal URL');
    parsed.hash = '';
    dealUrl = parsed.toString();
  }
  if (!dealId && !dealUrl) throw new Error('Missing removal target');
  return { dealId, dealUrl, title: clean(raw.title, 180), brand: clean(raw.brand, 120),
    reason: clean(raw.reason, 180) || 'aus Slack Live-Review entfernt' };
}

// Mirror social moderation identities without importing the Node-only scraper.
// A bounded login redirect prevents cyclic or adversarial next= chains.
function instagramKey(value, depth = 0) {
  if (depth > 4) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '') !== 'instagram.com') return '';
    if (/^\/accounts\/login\/?$/i.test(url.pathname) && url.searchParams.get('next')) {
      return instagramKey(new URL(url.searchParams.get('next'), 'https://instagram.com/').toString(), depth + 1);
    }
    const parts = url.pathname.split('/').filter(Boolean);
    const typeIndex = parts.findIndex(part => ['p', 'reel', 'reels', 'tv'].includes(part.toLowerCase()));
    const shortcode = typeIndex < 0 ? '' : String(parts[typeIndex + 1] || '').replace(/[^A-Za-z0-9_-].*$/, '');
    return shortcode ? `instagram:${shortcode}` : '';
  } catch { return ''; }
}

// Match the existing moderation URL identity, including flight query identity.
function canonicalUrl(value) {
  if (!value) return '';
  try {
    const instagram = instagramKey(value);
    if (instagram) return instagram;
    const url = new URL(value);
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.hostname === 'tiktok.com' || url.hostname.endsWith('.tiktok.com')) {
      const videoIndex = parts.findIndex(part => part.toLowerCase() === 'video');
      if (videoIndex >= 0 && parts[videoIndex + 1]) return `tiktok:video:${parts[videoIndex + 1].toLowerCase()}`;
    }
    if (/\/trip\/flights\/select$/i.test(url.pathname)) {
      const existing = new Map([...url.searchParams].map(([key, val]) => [key.toLowerCase(), val]));
      url.search = '';
      for (const key of ['originiata', 'destinationiata', 'dateout', 'datein']) {
        if (existing.has(key)) url.searchParams.set(key, existing.get(key).toLowerCase());
      }
    } else url.search = '';
    return url.toString().replace(/\/+$/, '').toLowerCase();
  } catch { return ''; }
}

async function markerKeys(removal) {
  const keys = [];
  if (removal.dealId) keys.push(`deal:removal:restore:id:${removal.dealId.toLowerCase()}`);
  if (removal.dealUrl) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalUrl(removal.dealUrl)));
    keys.push('deal:removal:restore:url:' + [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, '0')).join(''));
  }
  return keys;
}

function validRecord(record, requestId) {
  if (!record || record.version !== 1 || record.requestId !== requestId || !UUID.test(requestId) || !Number.isFinite(stamp(record.createdAt))) return false;
  try {
    const target = normalizedRemoval(record);
    return Object.entries(target).every(([key, value]) => value === record[key])
      && Number.isSafeInteger(record.attempts) && record.attempts >= 0
      && (record.lastAttemptAt === null || Number.isFinite(stamp(record.lastAttemptAt))); 
  } catch { return false; }
}

async function restored(kv, record) {
  for (const key of await markerKeys(record)) {
    const marker = await kv.get(key, 'json');
    if (marker && Number.isFinite(stamp(marker.cancelledAt)) && stamp(marker.cancelledAt) >= stamp(record.createdAt)
      && marker.generation !== record.restoreGenerations?.[key]) return true;
  }
  return false;
}

export async function checkDealRemovalIntent(env, requestId) {
  if (!UUID.test(String(requestId || ''))) return { active: false, reason: 'invalid-request', requestId: String(requestId || '') };
  const kv = storage(env);
  const record = await kv.get(PREFIX + requestId, 'json') || await kv.get(ARCHIVE + requestId, 'json');
  if (!validRecord(record, requestId)) return { active: false, reason: 'unknown-request', requestId };
  const base = { requestId, dealId: record.dealId, dealUrl: record.dealUrl };
  if (record.status !== 'pending') return { ...base, active: false, reason: record.status === 'confirmed' ? 'completed' : record.status };
  if (await restored(kv, record)) return { ...base, active: false, reason: 'cancelled' };
  return { ...base, active: true, reason: 'pending' };
}

export async function cancelDealRemovalRecovery(env, removal, { now = new Date() } = {}) {
  const kv = storage(env);
  const target = normalizedRemoval(removal);
  const marker = { cancelledAt: now.toISOString(), generation: crypto.randomUUID() };
  // Never expire a restore marker while an old removal intent might remain.
  for (const key of await markerKeys(target)) await kv.put(key, JSON.stringify(marker));
  return { ok: true, ...marker };
}

function githubClient(env, fetchImpl) {
  const token = env.GITHUB_WORKFLOW_TOKEN || env.GITHUB_TOKEN;
  if (!token) throw new Error('Removal recovery GitHub credentials missing');
  const owner = encodeURIComponent(env.GITHUB_OWNER || 'ataalla24-ux');
  const repo = encodeURIComponent(env.GITHUB_REPO || 'deal-finder');
  const ref = env.GITHUB_REF || 'main';
  const workflow = env.GITHUB_DEAL_MODERATION_WORKFLOW || 'deal-moderation.yml';
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
    'user-agent': 'freefinder-removal-recovery', 'x-github-api-version': '2022-11-28' };
  const request = async (path, body) => fetchImpl(base + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
  const read = async path => {
    const response = await request(path);
    if (!response.ok) throw new Error(`Removal GitHub read failed (${response.status})`);
    return response.json();
  };
  return { ref, workflow, request, read };
}

async function updatePending(kv, expected, patch) {
  const current = await kv.get(PREFIX + expected.requestId, 'json');
  if (!validRecord(current, expected.requestId) || current.status !== 'pending' || current.createdAt !== expected.createdAt
    || current.lastAttemptAt !== expected.lastAttemptAt || current.attempts !== expected.attempts || await restored(kv, current)) return null;
  const next = { ...current, ...patch };
  await kv.put(PREFIX + expected.requestId, JSON.stringify(next));
  return next;
}

async function archive(kv, record, status, now, extra = {}) {
  const current = await kv.get(PREFIX + record.requestId, 'json');
  if (!validRecord(current, record.requestId) || current.status !== 'pending' || current.createdAt !== record.createdAt
    || current.lastAttemptAt !== record.lastAttemptAt || current.attempts !== record.attempts) return false;
  if (status === 'confirmed' && await restored(kv, current)) return false;
  await kv.put(ARCHIVE + record.requestId, JSON.stringify({ ...current, ...extra, status, completedAt: now.toISOString() }));
  await kv.delete(PREFIX + record.requestId);
  return true;
}

async function dispatch(env, expected, client, now) {
  const kv = storage(env);
  const next = await updatePending(kv, expected, { attempts: Number(expected.attempts || 0) + 1,
    lastAttemptAt: now.toISOString(), dispatchStatus: 'requesting', lastError: '' });
  if (!next) return { dispatched: false, reason: 'superseded' };
  // Read back current authorization after the durable attempt marker.
  if (!(await checkDealRemovalIntent(env, next.requestId)).active) return { dispatched: false, reason: 'superseded' };
  let dispatched = false, error = '';
  try {
    const response = await client.request(`/actions/workflows/${encodeURIComponent(client.workflow)}/dispatches`, {
      ref: client.ref, inputs: { deal_id: next.dealId, deal_url: next.dealUrl, provider: '', text: '',
        reason: next.reason, removal_request_id: next.requestId },
    });
    if (response.status !== 204) throw new Error(`Removal GitHub dispatch failed (${response.status})`);
    dispatched = true;
  } catch (failure) { error = errorText(failure); }
  try { await updatePending(kv, next, { dispatchStatus: dispatched ? 'requested' : 'failed', lastError: error }); }
  catch (failure) { error ||= errorText(failure); }
  return { dispatched, ...(error ? { error } : {}) };
}

export async function enqueueDealRemoval(env, removal, { fetchImpl = fetch, now = new Date() } = {}) {
  const kv = storage(env);
  const target = normalizedRemoval(removal);
  const requestId = crypto.randomUUID();
  const restoreGenerations = {};
  for (const key of await markerKeys(target)) {
    const marker = await kv.get(key, 'json');
    if (marker?.generation) restoreGenerations[key] = marker.generation;
  }
  const record = { version: 1, requestId, ...target, createdAt: now.toISOString(), status: 'pending',
    attempts: 0, lastAttemptAt: null, restoreGenerations };
  // This is the acceptance boundary. No GitHub request precedes this write.
  await kv.put(PREFIX + requestId, JSON.stringify(record));
  let result;
  try { result = await dispatch(env, record, githubClient(env, fetchImpl), now); }
  catch (error) { result = { dispatched: false, error: errorText(error) }; }
  return { ok: true, queued: true, requestId, ...result };
}

function dealMatch(row, record) {
  const ids = [row?.id, row?.dealId, row?.submissionId, row?.slackTs].map(v => String(v || '').toLowerCase());
  return Boolean(record.dealId && ids.includes(record.dealId.toLowerCase())
    || record.dealUrl && canonicalUrl(row?.url || row?.dealUrl) === canonicalUrl(record.dealUrl));
}

function validateDocuments(documents, source = false) {
  if (!Array.isArray(documents['deals.json']?.deals)
    || !Array.isArray(documents['deal-map-locations.json']?.locations)) throw new Error('Removal snapshot has invalid feed/map');
  for (const name of ['deal-of-the-day.json', 'deal-of-the-week.json']) {
    const doc = documents[name];
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Object.hasOwn(doc, 'dealId')) throw new Error('Removal snapshot has invalid featured state');
  }
  if (source && !Array.isArray(documents['deal-moderation.json']?.hiddenDeals)) throw new Error('Removal snapshot has invalid moderation state');
  return documents;
}

function absent(documents, record) {
  if (documents['deals.json'].deals.some(row => dealMatch(row, record))) return false;
  const feedIds = new Set(documents['deals.json'].deals.map(row => String(row.id || '').toLowerCase()));
  if (!record.dealId && documents['deal-map-locations.json'].locations.some(row => [...(row.dealIds || []), ...(row.automaticDealIds || [])].some(id => !feedIds.has(String(id).toLowerCase())))) return false;
  if (documents['deal-map-locations.json'].locations.some(row => [...(row.dealIds || []), ...(row.automaticDealIds || [])]
    .some(id => record.dealId && String(id).toLowerCase() === record.dealId.toLowerCase()))) return false;
  return !['deal-of-the-day.json', 'deal-of-the-week.json'].some(name => dealMatch(documents[name], record));
}

async function snapshots(client, fetchImpl, now) {
  const commit = await client.read(`/commits/${encodeURIComponent(client.ref)}`);
  if (!/^[a-f0-9]{40,64}$/.test(commit?.sha || '')) throw new Error('Removal snapshot has invalid commit');
  const source = {};
  for (const file of [...FILES, 'deal-moderation.json']) {
    const body = await client.read(`/contents/docs/${file}?ref=${encodeURIComponent(commit.sha)}`);
    if (body?.encoding !== 'base64' || typeof body.content !== 'string') throw new Error('Removal snapshot file unavailable');
    source[file] = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.content.replace(/\s/g, '')), c => c.charCodeAt(0))));
  }
  validateDocuments(source, true);
  return { commit: commit.sha, source };
}

async function publicSnapshot(fetchImpl, now) {
  const publicDocs = {};
  for (const file of FILES) {
    const response = await fetchImpl(`https://freefinder.at/${file}?removal=${+now}`, {
      headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Removal public read failed (${response.status})`);
    publicDocs[file] = await response.json();
  }
  validateDocuments(publicDocs);
  return publicDocs;
}

async function recoverPublication(kv, client, commit, now) {
  const previous = await kv.get(PAGES_COOLDOWN, 'json');
  if (previous?.requestedAt && (!Number.isFinite(stamp(previous.requestedAt)) || stamp(previous.requestedAt) > +now)) throw new Error('Invalid Pages retry clock');
  if (Number.isFinite(stamp(previous?.requestedAt)) && stamp(previous.requestedAt) > +now - INTERVAL) return { action: 'publication-cooldown' };
  const pages = await client.read('/pages');
  if (!['legacy', 'workflow'].includes(pages?.build_type) || pages?.source?.branch !== client.ref || pages?.source?.path !== '/docs') {
    return { action: 'publication-config-unsupported', error: 'Existing Pages source is not supported main/docs' };
  }
  // The custom publisher has the same source, content checks and public-absence
  // confirmation. Replace the legacy build-status read/POST with one bounded
  // workflow-history read/dispatch; do not add requests or a new retry schedule.
  if (pages.build_type === 'workflow') {
    const workflow = 'pages-publication.yml';
    const payload = await client.read(`/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(client.ref)}&per_page=20`);
    if (!Array.isArray(payload?.workflow_runs) || payload.workflow_runs.length > 20
      || payload.workflow_runs.some(run => !run || typeof run.status !== 'string')) {
      throw new Error('Removal Pages workflow history invalid');
    }
    if (payload.workflow_runs.some(run => run.status !== 'completed')) return { action: 'publication-building' };
    // A successful no-change/verify-only workflow is not proof of deployment.
    // Source-clean plus persistently stale/unavailable public data authorizes
    // this existing cooldown-limited recovery, never completion of the intent.
    await kv.put(PAGES_COOLDOWN, JSON.stringify({ requestedAt: now.toISOString(), commit, status: 'requesting' }));
    const response = await client.request(`/actions/workflows/${workflow}/dispatches`, {
      ref: client.ref, inputs: { verify_only: 'false' },
    });
    if (response.status !== 204) throw new Error(`Removal Pages dispatch failed (${response.status})`);
    await kv.put(PAGES_COOLDOWN, JSON.stringify({ requestedAt: now.toISOString(), commit, status: 'requested' }));
    return { action: 'publication-requested' };
  }
  const build = await client.read('/pages/builds/latest');
  if (['building', 'queued'].includes(build?.status)) return { action: 'publication-building' };
  if (build?.status === 'built' && build.commit === commit) return { action: 'publication-awaiting-propagation' };
  if (build?.status !== 'errored' && !(build?.status === 'built' && /^[a-f0-9]{40,64}$/.test(build.commit || '') && build.commit !== commit)) {
    return { action: 'publication-status-unknown', error: 'Existing Pages build state cannot be retried safely' };
  }
  await kv.put(PAGES_COOLDOWN, JSON.stringify({ requestedAt: now.toISOString(), commit, status: 'requesting' }));
  const response = await client.request('/pages/builds', {});
  if (response.status !== 201) throw new Error(`Removal Pages build failed (${response.status})`);
  await kv.put(PAGES_COOLDOWN, JSON.stringify({ requestedAt: now.toISOString(), commit, status: 'requested' }));
  return { action: 'publication-requested' };
}

export async function runDealRemovalRecovery(env, { fetchImpl = fetch, now = new Date() } = {}) {
  const kv = storage(env);
  const priorCursor = await kv.get(CURSOR, 'json');
  let cursor = typeof priorCursor?.cursor === 'string' ? priorCursor.cursor : '';
  const names = [];
  for (let page = 0; page < 5 && names.length < 20; page++) {
    const listed = await kv.list({ prefix: PREFIX, limit: 20 - names.length, ...(cursor ? { cursor } : {}) });
    if (!Array.isArray(listed?.keys) || typeof listed.list_complete !== 'boolean') throw new Error('Removal queue listing failed');
    names.push(...listed.keys.map(row => row?.name).filter(name => typeof name === 'string' && name.startsWith(PREFIX)));
    if (names.length > 20) throw new Error('Removal queue exceeded requested page limit');
    const next = listed.list_complete ? '' : listed.cursor;
    if (!listed.list_complete && (typeof next !== 'string' || !next || next === cursor)) throw new Error('Removal queue cursor did not advance');
    cursor = next;
    if (listed.list_complete) break;
  }
  const results = [];
  let dispatched = 0, sourcePromise, publicPromise, metadataPromise, runsPromise, pagesPromise;
  const client = names.length ? githubClient(env, fetchImpl) : null;
  const getSnapshot = () => sourcePromise ||= snapshots(client, fetchImpl, now);
  const getMetadata = () => metadataPromise ||= client.read(`/actions/workflows/${encodeURIComponent(client.workflow)}`);
  const getRuns = () => runsPromise ||= client.read(`/actions/workflows/${encodeURIComponent(client.workflow)}/runs?branch=${encodeURIComponent(client.ref)}&per_page=100`);
  // Rotate attempts even when all pending keys fit in one page: repeatedly
  // failing early UUIDs cannot consume every dispatch slot forever.
  const ordered = [];
  for (const name of names) {
    try { ordered.push({ name, record: await kv.get(name, 'json') }); }
    catch (error) { ordered.push({ name, readError: error }); }
  }
  const priority = record => record?.lastAttemptAt ? (stamp(record.lastAttemptAt) || Infinity) : 0;
  ordered.sort((a, b) => priority(a.record) - priority(b.record) || a.name.localeCompare(b.name));
  for (const { name, record, readError } of ordered) {
    const requestId = name.slice(PREFIX.length);
    try {
      if (readError) throw readError;
      if (!validRecord(record, requestId) || record.status !== 'pending' || stamp(record.createdAt) > +now) throw new Error('Invalid pending removal intent');
      const guard = await checkDealRemovalIntent(env, requestId);
      if (!guard.active) {
        if (guard.reason === 'cancelled') await archive(kv, record, 'cancelled', now, { cancellationReason: 'newer-restore' });
        results.push({ requestId, action: guard.reason }); continue;
      }
      if (record.lastAttemptAt && (!Number.isFinite(stamp(record.lastAttemptAt)) || stamp(record.lastAttemptAt) > +now)) throw new Error('Invalid removal retry clock');
      if (record.lastAttemptAt && +now - stamp(record.lastAttemptAt) < INTERVAL) {
        results.push({ requestId, action: 'cooldown' }); continue;
      }
      const metadata = await getMetadata();
      if (metadata?.state !== 'active') { results.push({ requestId, action: 'disabled' }); continue; }
      const snapshot = await getSnapshot();
      const sourceClean = snapshot.source['deal-moderation.json'].hiddenDeals.some(row => dealMatch(row, record)) && absent(snapshot.source, record);
      const publicResult = sourceClean ? await (publicPromise ||= publicSnapshot(fetchImpl, now)
        .then(documents => ({ documents })).catch(error => ({ error: errorText(error) }))) : null;
      if (sourceClean && publicResult.documents && absent(publicResult.documents, record)) {
        const done = await archive(kv, record, 'confirmed', now, { confirmedCommit: snapshot.commit });
        results.push({ requestId, action: done ? 'confirmed' : 'superseded' }); continue;
      }
      if (sourceClean) {
        const firstConfirmed = Number.isFinite(stamp(record.sourceConfirmedAt)) && stamp(record.sourceConfirmedAt) <= +now ? record.sourceConfirmedAt : now.toISOString();
        const saved = await updatePending(kv, record, { sourceConfirmedAt: firstConfirmed, sourceCommit: snapshot.commit });
        if (!saved) { results.push({ requestId, action: 'superseded' }); continue; }
        if (+now - stamp(firstConfirmed) < INTERVAL) { results.push({ requestId, action: 'publication-pending', ...(publicResult.error ? { error: publicResult.error } : {}) }); continue; }
        if (!(await checkDealRemovalIntent(env, requestId)).active) { results.push({ requestId, action: 'superseded' }); continue; }
        const publication = await (pagesPromise ||= recoverPublication(kv, client, snapshot.commit, now));
        results.push({ requestId, ...publication, ...(publicResult.error ? { publicError: publicResult.error } : {}) }); continue;
      }
      const runs = await getRuns();
      if (!Array.isArray(runs?.workflow_runs)) throw new Error('Removal workflow history invalid');
      const matching = runs.workflow_runs.filter(row => row?.event === 'workflow_dispatch' && row.display_title === `Slack removal ${requestId}`);
      if (matching.some(row => row.status !== 'completed')) { results.push({ requestId, action: 'already-running' }); continue; }
      if (dispatched >= 3) { results.push({ requestId, action: 'batch-limit' }); continue; }
      const result = await dispatch(env, record, client, now);
      dispatched += 1;
      results.push({ requestId, action: result.dispatched ? 'requested' : result.reason || 'failed', ...(result.error ? { error: result.error } : {}) });
    } catch (error) { results.push({ requestId, action: 'failed', error: errorText(error) }); }
  }
  await kv.put(CURSOR, JSON.stringify({ cursor }));
  const degraded = results.some(row => ['failed', 'disabled'].includes(row.action) || row.action.startsWith('publication-'));
  return { checkedAt: now.toISOString(), action: degraded ? 'failed' : names.length ? 'checked' : 'idle',
    status: degraded ? 'degraded' : 'ok', scanned: names.length, dispatched, results };
}
