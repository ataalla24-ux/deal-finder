import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DAILY_GUIDE_GOAL } from '../scraper/instagram-food-bloggers.js';
import { fixedViennaTags, viennaCatalog, viennaCycleDays, rotatingHashtags, viennaWindow } from '../scraper/instagram-vienna-hashtags.js';
import { coverageDay } from '../scraper/instagram-daily-coverage.js';
import { DAILY_VIENNA_START, DAILY_VIENNA_TAGS } from '../scraper/instagram-daily-priorities.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.join(__dirname, '..');
const reportPath = path.join(root, 'docs', 'meta-instagram-report.json');

function fail(message) {
  console.error(`meta instagram report invalid: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(reportPath)) fail('report file is missing');

let report;
try {
  report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
} catch (error) {
  fail(`report is not valid JSON (${error.message})`);
}

const validStatuses = new Set(['ok', 'degraded', 'legitimate-zero']);
if (!validStatuses.has(report?.status)) fail(`collector status is ${report?.status || 'missing'}`);
if (!report?.configured?.adLibrary && !report?.configured?.instagramGraph) fail('no Meta source is configured');
if (!Number.isFinite(Number(report?.totalDeals))) fail('totalDeals is missing');

for (const [sourceName, source] of Object.entries(report?.sources || {})) {
  if (source?.status === 'failed') {
    console.warn(`${sourceName} failed; another configured source kept the collector operational`);
  }
  if (!Number.isFinite(Number(source?.fetched))) fail(`${sourceName}.fetched is missing`);
  if (!Array.isArray(source?.errors)) fail(`${sourceName}.errors is missing`);
}

const tags = report.sources?.instagramGraph?.viennaHashtags;
const tagLines = [];
if (tags) {
  const { rotating, freshReads, captions } = tags;
  const observed = (report.sources.instagramGraph.coverage || [])
    .filter(row => row.pages > 0 && !row.cacheHit && row.source?.startsWith('#')).map(row => row.source.slice(1));
  const active = rotatingHashtags(Date.parse(report.generatedAt));
  if (tags.cycleDays !== undefined || Date.parse(report.generatedAt) >= DAILY_VIENNA_START) {
    const now = Date.parse(report.generatedAt);
    const extra = tags.catchUp ?? [];
    if (!Array.isArray(extra) || extra.some(tag => {
      const window = viennaWindow(tag, now);
      return !window || now < window.end || now >= window.retryEnd;
    }) || (extra.length && !tags.progress)) fail('invalid Instagram catch-up window');
    const configured = [...(tags.fixed || []), ...(rotating || []), ...extra];
    const planned = report.sources.instagramGraph.plannedHashtags;
    if (tags.cycleDays !== viennaCycleDays(now) || !Array.isArray(tags.fixed) || tags.fixed.some(tag => !fixedViennaTags(now).includes(tag))
        || new Set(configured).size !== configured.length || configured.length !== report.discoveryBudget.hashtagPoolSize
        || !Array.isArray(planned) || new Set(planned).size !== planned.length || planned.some(tag => !configured.includes(tag))
        || (tags.cycleDays === 1 && planned.length > 8)
        || report.selectedHashtags.some(tag => !planned.includes(tag))) fail('invalid Instagram rotation selection');
    if (tags.cycleDays === 1) tagLines.push(`- Täglicher Suchplan mit ${tags.fixed.length} freigegebenen Begriffen aus ${tags.catalogSize}.`);
    else tagLines.push(`- Shared rotation — ${tags.cycleDays} days, ${tags.fixed.length} fixed terms, active group ${rotating.map(t => '#' + t).join(', ') || 'closed'}.`);
    const p = tags.progress;
    if (p) {
      const asOf = Date.parse(p.asOf);
      const catalog = viennaCatalog(asOf);
      const subset = (list, allowed) => Array.isArray(list) && list.length === new Set(list).size
        && list.every(tag => allowed.includes(tag));
      const partition = [p.complete, p.partial, p.missing, p.notDue];
      if (!Number.isFinite(asOf) || asOf < now || asOf > now + 65 * 60000 || p.day !== coverageDay(asOf)
          || tags.fixed.length !== fixedViennaTags(now).length || active.length !== rotating.length
          || !partition.every(list => subset(list, catalog)) || !subset(partition.flat(), catalog)
          || partition.flat().length !== catalog.length
          || catalog.some(tag => p.notDue.includes(tag) !== (!fixedViennaTags(asOf).includes(tag) && !viennaWindow(tag, asOf)))
          || !subset(p.paused, [...p.partial, ...p.missing]) || !subset(p.waitingForRotation, [...p.partial, ...p.missing])
          || [...p.partial, ...p.missing].some(tag => p.waitingForRotation.includes(tag) !== (asOf >= viennaWindow(tag, asOf)?.retryEnd))
          || !subset(tags.slotDeferred, planned) || tags.slotDeferred.some(tag => report.selectedHashtags.includes(tag))
          || !subset(p.today?.complete, catalog) || !subset(p.today?.partial, catalog)
          || !subset([...p.today.complete, ...p.today.partial], catalog)) fail('invalid Instagram hashtag queue');
      const pending = [...p.partial, ...p.missing].map(tag => '#' + tag);
      tagLines.push(`- Hashtag-Stand am ${p.day} (Wien) — ${p.complete.length} vollständig, ${p.partial.length} teilweise, ${p.missing.length} ohne Abruf, ${p.notDue.length} noch nicht fällig. Fixe Begriffe zählen pro Tag, rotierende seit ihrer letzten Öffnung.`,
        `- Heute gelesen — ${p.today.complete.length} vollständig und ${p.today.partial.length} teilweise. Nachholfenster — ${extra.filter(tag => freshReads.includes(tag)).length} von ${extra.length} frisch gelesen.`,
        `- Offen — ${pending.join(', ') || 'keine'}. Davon ${p.paused.length} mit Quellensperre und ${p.waitingForRotation.length} bis zur nächsten Rotation vorgemerkt.`);
    }
  }
  const validCounts = (counts, validKey) => counts && typeof counts === 'object' && !Array.isArray(counts)
    && Object.entries(counts).every(([key, n]) => validKey(key) && Number.isSafeInteger(n) && n > 0 && n <= captions.matched);
  if (tags.catalogSize !== viennaCatalog(Date.parse(tags.progress?.asOf || report.generatedAt)).length || !Array.isArray(rotating) || new Set(rotating).size !== rotating.length
      || rotating.some(tag => !active.includes(tag)) || !Array.isArray(freshReads)
      || new Set(freshReads).size !== freshReads.length || freshReads.length !== observed.length
      || freshReads.some(tag => !observed.includes(tag) || !report.selectedHashtags.includes(tag))
      || report.selectedHashtags.length > report.discoveryBudget.maxHashtagsPerRun
      || !Number.isSafeInteger(captions?.posts) || !Number.isSafeInteger(captions.matched)
      || captions.matched < 0 || captions.matched > captions.posts
      || !validCounts(captions.districts, key => /^(?:[1-9]|1\d|2[0-3])$/.test(key))
      || !validCounts(captions.topics, key => ['opening','discount','offer','free','kostenlos','gratis'].includes(key))) {
    fail('invalid Instagram hashtag coverage');
  }
  tagLines.push(`- Vienna hashtags — ${tags.catalogSize} in catalog, ${rotating.length} in rotation now, ${freshReads.length} fresh reads including ${freshReads.filter(tag => rotating.includes(tag)).length} rotating tags.`,
    `- Caption matches — ${captions.matched} of ${captions.posts} posts with captions, ${Object.keys(captions.districts).length} districts represented.`);
}

const slack = report.sources?.instagramGraph?.hashtagSlack;
const slackLines = [];
if (slack?.available === false) slackLines.push('Slack-Zustellungen konnten nicht ausgewertet werden.');
else if (slack) {
  const metrics = ['delivered', 'standard', 'review', 'meta', 'combined', 'firstOffers',
    'approved', 'published', 'food', 'foodApproved', 'foodPublished'];
  const valid = value => metrics.every(key => Number.isSafeInteger(value?.[key]) && value[key] >= 0
      && value[key] <= value.delivered)
    && value.delivered === value.standard + value.review && value.delivered === value.meta + value.combined
    && value.foodApproved <= Math.min(value.approved, value.food)
    && value.foodPublished <= Math.min(value.published, value.food);
  if (!Array.isArray(slack.rows) || slack.rows.length !== DAILY_VIENNA_TAGS.length
      || slack.rows.some((row, i) => row?.tag !== DAILY_VIENNA_TAGS[i])
      || slack.day !== coverageDay(Date.parse(report.generatedAt))
      || slack.since !== new Date(DAILY_VIENNA_START).toISOString()
      || !['today', 'last30Days', 'sinceStart', 'history'].every(period =>
        [...slack.rows, slack.selected, slack.unknown, slack.other].every(row => valid(row?.[period]))
        && metrics.every(key => slack.selected[period][key] === slack.rows.reduce((n, r) => n + r[period][key], 0))))
    fail('invalid Instagram hashtag delivery counts');
  const rows = [...slack.rows].sort((a,b) => b.last30Days.foodPublished - a.last30Days.foodPublished
    || b.last30Days.food - a.last30Days.food || b.last30Days.delivered - a.last30Days.delivered);
  slackLines.push('', '### Wiener Hashtags und Slack', '',
    `Pro Instagram-Beitrag zählt eine bestätigte Karte. Stand zum Laufbeginn am ${slack.day} in Wien. Die Spalten für 30 Tage schließen heute ein.`,
    'Essen und Kaffee sind die erfassten Kategorien. Freigaben und Veröffentlichungen beziehen sich auf diese beiden Kategorien.', '',
    '| Hashtag | Abruf heute | Slack heute | Slack seit Umstellung | Slack 30 Tage | davon Prüfkanal | Essen und Kaffee | Freigegeben | Veröffentlicht |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|');
  const p = tags?.progress;
  for (const {tag, today, sinceStart, last30Days: m} of rows) {
    const status = !p || p.day !== slack.day ? '–' : p.today.complete.includes(tag) ? 'vollständig'
      : p.today.partial.includes(tag) ? 'teilweise' : p.paused.includes(tag) ? 'pausiert'
      : p.notDue.includes(tag) || !tags.fixed.includes(tag) ? 'wartet' : 'offen';
    slackLines.push(`| #${tag} | ${status} | ${today.delivered} | ${sinceStart.delivered} | ${m.delivered} | ${m.review} | ${m.food} | ${m.foodApproved} | ${m.foodPublished} |`);
  }
  slackLines.push('');
}

const daily = report.accountCoverage?.daily;
const dailyLines = [];
for (const snapshot of [daily, daily?.previousDay].filter(Boolean)) {
  const {day,summary:s} = snapshot;
  const valid = row => row && ['total','checked','remaining','paused'].every(k => Number.isSafeInteger(row[k]) && row[k] >= 0)
    && row.checked + row.remaining + row.paused === row.total;
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !valid(s) || !valid(s.scouts)
      || s.eligible !== s.checked + s.remaining || s.attempted + s.skipped !== s.total
      || s.attempted !== s.checked + s.failedAttempts
      || s.run.attempted !== s.run.successful + s.run.failed
      || (snapshot === daily && s.total !== report.accountCoverage.totalAccounts)) fail('invalid daily Instagram coverage');
  dailyLines.push(`- ${day} (Vienna, last recorded scan) — ${s.checked} checked, ${s.remaining} still open, ${s.paused} paused out of ${s.total} profiles. Creators, discovery and platforms — ${s.scouts.checked} checked, ${s.scouts.remaining} open, ${s.scouts.paused} paused.`);
  const guides = s.foodGuides;
  if (guides) {
    if (!valid(guides) || ['total','checked','remaining','paused'].some(key =>
        guides[key] > s.roles.creator[key] + s.roles.discovery[key])) fail('invalid food guide coverage');
    const missing = Math.max(0, DAILY_GUIDE_GOAL - guides.checked);
    dailyLines.push(`- ${day} · Wiener Food-Blogger und Gastro-Seiten — **${guides.checked} von ${guides.total} geprüft**, ${guides.remaining} offen, ${guides.paused} pausiert. Tagesziel ${DAILY_GUIDE_GOAL} · ${missing ? missing+' fehlen' : 'erreicht'}.`);
  }
}

const budget = report.mediaClassificationBudget;
const media = report.sources?.instagramGraph?.mediaEvidence;
const budgetLines = [];
if (budget?.mode === 'all-eligible') {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const audit = (ids, n) => Array.isArray(ids) && ids.length === n
    && ids.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id));
  const text = media?.textScreen;
  if (!count(media?.aiCalls) || !count(media?.totalModelCalls)
    || !['calls','reviewed','reused','potential','irrelevant','unsure','inputTokens','outputTokens'].every(k => count(text?.[k]))
    || media.totalModelCalls !== media.aiCalls + text.calls || media.totalModelCalls !== budget.callsThisRun
    || !audit(media.audit?.aiCallIds,media.aiCalls) || !audit(media.audit?.textScreenIds,text.reviewed))
    fail('inconsistent Instagram media and text counts');
  // Print only counters and a controlled label. Text hints do not authorize a deal.
  const reason = budget.limitReason === 'instagram-provider-limit-invalid'
    ? 'provider guard invalid' : budget.limitReason ? 'processing on hold' : 'no local count limit';
  budgetLines.push(
    `- AI requests in this run — ${media.totalModelCalls} total, including ${media.aiCalls} individual checks and ${text.calls} text batches.`,
    `- Preliminary text review — ${text.reviewed} newly checked, ${text.reused} reused, ${text.potential} potential, ${text.irrelevant} irrelevant, ${text.unsure} uncertain.`,
    `- Eligible posts — ${reason}. Provider and credit safeguards remain active.`);
} else {
  budgetLines.push(
  `- AI budget: ${report.mediaClassificationBudget?.usedBeforeRun || 0} previously used + ${report.mediaClassificationBudget?.callsThisRun || 0} this run / ${report.mediaClassificationBudget?.maxPer24Hours ?? 'unknown'} per rolling 24 hours; ${report.mediaClassificationBudget?.remaining ?? 'unknown'} left`,
  `- AI pacing: ${report.mediaClassificationBudget?.maxPerPacingWindow ?? 'unknown'} calls / ${report.mediaClassificationBudget?.pacingHours ?? 'unknown'} hours; ${report.mediaClassificationBudget?.limitReason || 'capacity available'}${report.mediaClassificationBudget?.nextAvailableAt ? `, next slot ${report.mediaClassificationBudget.nextAvailableAt}` : ''}`,
  );
}

const summary = [
  '## Meta Instagram discovery',
  '',
  `- Status: **${report.status}**`,
  ...dailyLines,
  `- Verified candidates: **${report.totalDeals}** (${report.newDeals || 0} newly observed; not manual Slack approvals)`,
  `- Food candidates: ${report.foodDiscovery?.foodDeals || 0} (${report.foodDiscovery?.newFoodDeals || 0} newly observed)`,
  `- Food account share: ${report.foodDiscovery?.selectedFoodAccounts || 0}/${report.selectedAccounts?.length || 0}`,
  `- Ad Library: ${report.sources?.adLibrary?.status || 'unknown'} (${report.sources?.adLibrary?.fetched || 0} fetched)`,
  `- Collection priority: ${report.collectionPolicy?.order || 'legacy order'}; Ad Library allowance ${report.collectionPolicy?.adMaxRequests ?? 'legacy'} calls, head refresh ${report.collectionPolicy?.adHeadRescanHours ?? 1}h / empty ${report.collectionPolicy?.adEmptyHeadRescanHours ?? 3}h`,
  `- Shared calls used before Ads: ${report.collectionPolicy?.sharedRequestsBeforeAds ?? 'not recorded'}; by Ads: ${report.sources?.adLibrary?.coverage?.sharedRequestsUsed ?? 'not recorded'}`,
  `- Ad coverage: ${report.sources?.adLibrary?.coverage?.requests || 0} requests, ${report.sources?.adLibrary?.selectedTerms?.length || 0}/${report.sources?.adLibrary?.coverage?.queries || 0} queries, ${report.sources?.adLibrary?.coverage?.pendingPages || 0} resumable queries; ${report.sources?.adLibrary?.coverage?.stopReason || 'legacy scan'}`,
  `- Instagram Graph: ${report.sources?.instagramGraph?.status || 'unknown'} (${report.sources?.instagramGraph?.fetched || 0} fetched)`,
  `- Distinct new Graph candidates against collector history: ${report.sources?.instagramGraph?.newUniqueAccepted ?? 'not recorded'} (includes validated media backlog; source priority learns only from actual current reads)`,
  `- Media OCR: ${report.sources?.instagramGraph?.mediaEvidence?.status || 'not-run'} (${report.sources?.instagramGraph?.mediaEvidence?.withOcrText || 0} with text)`,
  ...(report.sources?.instagramGraph?.mediaEvidence?.localReview ? [
    '- Local first pass (including prior queue and age-outs): ' + JSON.stringify(report.sources.instagramGraph.mediaEvidence.localReview),
  ] : []),
  `- OCR cache hits: ${report.sources?.instagramGraph?.mediaEvidence?.cached || 0}`,
  `- Durable media backlog: ${report.sources?.instagramGraph?.mediaEvidence?.backlogPending || 0} pending, ${report.sources?.instagramGraph?.mediaEvidence?.backlogResumed || 0} resumed, ${report.sources?.instagramGraph?.mediaEvidence?.backlogExpired || 0} passed the source-age window`,
  `- Collector outbox: ${report.outbox?.freshlyVerified || 0} freshly verified, ${report.outbox?.retained || 0} retained for delivery`,
  `- AI media classifications: ${report.sources?.instagramGraph?.mediaEvidence?.aiCalls || 0} (${report.sources?.instagramGraph?.mediaEvidence?.aiAccepted || 0} accepted)`,
  `- AI availability: ${report.sources?.instagramGraph?.mediaEvidence?.aiCircuit?.code || 'no global failure recorded'}`,
  ...budgetLines,
  `- Quota storage: ${JSON.stringify((report.sources?.instagramGraph?.sharedQuota || report.sources?.adLibrary?.sharedQuota)?.storageFailure || 'no storage failure recorded')}`,
  `- Sources on cooldown: ${(report.sources?.instagramGraph?.skippedCooldown?.accounts || 0) + (report.sources?.instagramGraph?.skippedCooldown?.hashtags || 0)}`,
  `- Selected accounts: ${Array.isArray(report.selectedAccounts) ? report.selectedAccounts.length : 0}`,
  `- Account coverage: ${report.accountCoverage?.checkedLast7Days || 0}/${report.accountCoverage?.totalAccounts || report.accountCatalogSize || 0} queried within seven days`,
  `- Directory coverage: ${report.accountCoverage?.directoryCheckedLast7Days || 0}/${report.accountCoverage?.directoryAccounts || 0}; ${report.accountCoverage?.directoryUnchecked || 0} without a recorded query`,
  `- First checks this run: ${report.accountCoverage?.firstChecksThisRun || 0}`,
  `- Shared quota: ${(report.sources?.instagramGraph?.sharedQuota || report.sources?.adLibrary?.sharedQuota)?.requests || 0} calls, current operational budget ${(report.sources?.instagramGraph?.sharedQuota || report.sources?.adLibrary?.sharedQuota)?.limitPerHour || 'unknown'}/hour; highest usage ${(report.sources?.instagramGraph?.sharedQuota || report.sources?.adLibrary?.sharedQuota)?.highestUsagePercent || 0}%; not a published Meta maximum`,
  `- Selected hashtags: ${Array.isArray(report.selectedHashtags) ? report.selectedHashtags.length : 0}/${report.discoveryBudget?.hashtagPoolSize || 0}`,
  ...tagLines,
  `- Hashtag posts accepted: ${Object.values(report.sources?.instagramGraph?.hashtagYield || {}).reduce((sum, row) => sum + Number(row?.recentAccepted || 0), 0)}`,
  ...slackLines,
  '',
].join('\n');

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}

console.log(`meta instagram report valid: ${report.status}, ${report.totalDeals} deal(s)`);
