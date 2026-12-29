import '../sentry/instrument.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadInstagramGraphEvidence } from './instagram-graph-evidence.js';
import { enrichCommunityCard, communityHasHumanDecision } from './community-card-enrichment.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const ENV_PATH = path.join(ROOT, '.env');
const PUSH_CONFIG_PATH = path.join(DOCS_DIR, 'push-config.json');
const OUTPUT_PATH = path.join(ROOT, '.community-internal/intake.json');

function loadEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return;
  const lines = fs.readFileSync(ENV_PATH, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

function cleanText(value) {
  return (typeof value === 'string' || typeof value === 'number' ? String(value) : '').trim().replace(/\s+/g, ' ');
}

function loadPushConfig() {
  if (!fs.existsSync(PUSH_CONFIG_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(PUSH_CONFIG_PATH, 'utf-8'));
  } catch {
    return {};
  }
}

function getApiBase() {
  const fromEnv = cleanText(process.env.COMMUNITY_API_BASE);
  if (fromEnv) return fromEnv.replace(/\/+$/, '');

  const cfg = loadPushConfig();
  const fromConfig = cfg && cfg.referralEnabled ? cleanText(cfg.referralApiBase) : '';
  return fromConfig.replace(/\/+$/, '');
}

function normalizeSubmissionDeal(submission) {
  const rawTimestamp = submission?.submittedAt;
  const timestamp = typeof rawTimestamp === 'number' || /^\d+$/.test(cleanText(rawTimestamp))
    ? Number(rawTimestamp) : Date.parse(cleanText(rawTimestamp));
  const submittedAt = timestamp > 0 && Number.isFinite(new Date(timestamp).getTime())
    ? new Date(timestamp).toISOString() : '';
  const brand = cleanText(submission?.brand) || 'Community Fund';
  const title = cleanText(submission?.title) || 'Community-Deal prüfen';
  const logo = cleanText(submission?.logo) || '🔗';
  const description = cleanText(submission?.description) || '📨 Von der Community eingereicht. Bitte Link, Ort und Ablauf prüfen, bevor der Deal live geht.';
  const category = cleanText(submission?.category).toLowerCase() || 'wien';
  const type = cleanText(submission?.type).toLowerCase() || 'rabatt';
  const distance = cleanText(submission?.distance) || 'Bitte prüfen';
  const expires = cleanText(submission?.expires);
  const missingFields = [];
  if (!cleanText(submission?.title)) missingFields.push('Angebot/Titel');
  if (!cleanText(submission?.brand)) missingFields.push('Anbieter');
  if (!cleanText(submission?.description)) missingFields.push('Beschreibung');
  if (!cleanText(submission?.distance)) missingFields.push('Ort');
  if (!expires) missingFields.push('Ablauf');
  if (!submittedAt) missingFields.push('Einreichungszeitpunkt');

  return {
    id: `community:${cleanText(submission?.id)}`,
    submissionId: cleanText(submission?.id),
    brand,
    logo,
    title,
    description,
    type,
    category,
    source: 'Community Submission',
    originSource: 'community-submission',
    url: cleanText(submission?.url),
    expires,
    distance,
    hot: false,
    isNew: true,
    votes: 1,
    priority: 4,
    qualityScore: 0,
    pubDate: submittedAt,
    pubDateSource: 'communitySubmission',
    // Never replace a malformed original time with "now" and renew retention.
    submittedAt: submittedAt || cleanText(rawTimestamp),
    missingFields,
    imageApprovalRequired: true,
    communityExtraction: { status: 'needs-review', sourceStatus: 'submitted-only', requiresReview: true },
    // Keep submitted wording separate from optional local Graph additions.
    // Deliberately whitelist offer fields, never raw submitter/IP metadata.
    submittedContent: Object.fromEntries(['brand', 'title', 'description', 'distance', 'expires', 'url', 'category', 'type', 'logo']
      .map(key => [key, typeof submission?.[key] === 'string' ? submission[key] : cleanText(submission?.[key])])),
  };
}

function readPreviousIntake() {
  try {
    const payload = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
    if (!Array.isArray(payload?.deals)) throw new Error('Invalid private intake');
    return payload.deals;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    // A corrupt private cache must not silently erase reviewed/edited content.
    throw error;
  }
}

function writePrivateIntake(payload) {
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true, mode: 0o700 });
  const temporary = `${OUTPUT_PATH}.${process.pid}.tmp`;
  let fd;
  let created = false;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    created = true;
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, OUTPUT_PATH);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (created) fs.rmSync(temporary, { force: true });
  }
}

async function main() {
  const apiBase = getApiBase();
  const token = cleanText(process.env.COMMUNITY_SYNC_TOKEN);

  if (!apiBase) {
    throw new Error('COMMUNITY_API_BASE fehlt und push-config.json enthält keine referralApiBase');
  }
  if (!token) {
    throw new Error('COMMUNITY_SYNC_TOKEN fehlt');
  }

  // The old Worker ignores pages=1 and returns one page without a cursor.
  // Never replace a reviewed cache with a partial response from a newer one.
  const endpoint = new URL(apiBase+'/api/deals/submissions/admin/pending?limit=100&status=pending&pages=1');
  const submissions = [], ids = new Set(), cursors = new Set();
  while (true) {
    const res = await fetch(endpoint.href, {
      redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.ok) throw new Error(`Community fetch failed: ${res.status}`);
    if (!Array.isArray(body.submissions) || body.submissions.length > 100) throw new Error('Invalid community submissions response');
    for (const row of body.submissions) {
      if (row?.id && ids.has(row.id)) continue;
      if (row?.id) ids.add(row.id);
      submissions.push(row);
    }
    const cursor = body.nextCursor;
    if (cursor === undefined || cursor === '') break;
    if (typeof cursor !== 'string' || cursor.length > 2048 || cursors.has(cursor) || cursors.size >= 99) {
      throw new Error('Invalid or stalled community submissions cursor');
    }
    cursors.add(cursor);
    endpoint.searchParams.set('cursor', cursor);
  }
  const previous = readPreviousIntake();
  const cached = new Map(previous.filter(d => d?.submissionId && d.id === `community:${d.submissionId}`)
    .map(d => [d.submissionId, d]));
  const graphEvidence = loadInstagramGraphEvidence().byKey;
  const deals = [];
  for (const [index, submission] of submissions.entries()) {
    const id = cleanText(submission?.id);
    if (!/^[0-9a-z][0-9a-z-]{0,79}$/i.test(id)) {
      console.warn(`Community intake: invalid identifier at row ${index + 1}; other submissions continue`);
      continue;
    }
    const old = cached.get(id);
    if (old && communityHasHumanDecision(old)) { deals.push(old); continue; }
    // Initial Slack intake is unconditional for saved submissions. Source/model
    // extraction belongs to later review, never ahead of this private persist.
    // Preserve checked drafts and their proof times instead of rebuilding them.
    const base = old || normalizeSubmissionDeal(submission);
    try { deals.push(enrichCommunityCard(base, graphEvidence)); }
    catch {
      // Optional retained evidence can be malformed; keep this row's raw draft
      // and continue the batch without a request to repair its source.
      deals.push(base);
      console.warn(`Community intake: local evidence unavailable at row ${index + 1}; saved draft retained`);
    }
  }
  console.log(`Community intake: ${deals.length} saved drafts; no source or model requests`);

  const payload = {
    deals,
    totalDeals: deals.length,
    updatedAt: new Date().toISOString(),
  };

  writePrivateIntake(payload);
  console.log(`✅ community submissions fetched: ${deals.length}`);
}

main().catch((error) => {
  console.error('❌ fetch-community-submissions failed:', error.message);
  process.exit(1);
});
