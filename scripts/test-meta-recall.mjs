import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConfig, normalizeAdLibraryItem, normalizeGraphMediaItem, retainMetaOutbox, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { currentOriginalOffer } from '../scraper/current-original-offer.js';
import { hasFreshActiveAdEvidence } from '../scraper/meta-ad-library-coverage.js';
import { enrichInstagramGraphMedia } from '../scraper/instagram-media-evidence.js';
import { mergeMediaBacklog, saveMediaBacklog } from '../scraper/instagram-media-backlog.js';
import { buildSocialFoodArtifacts, buildAndWriteSocialFoodAudit } from '../scraper/social-food-audit.js';
import { normalizeSocialAuditCandidate } from '../scraper/social-food-audit-utils.js';
import { selectSocialFoodReviewDeals, normalizeDeal } from '../scraper/slack-notify.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import {
  buildInstagramGraphEvidencePayload,
  enrichDealWithInstagramGraphEvidence,
  graphPostEvidenceFromEntry,
  loadInstagramGraphEvidenceReferences,
} from '../scraper/instagram-graph-evidence.js';

const now = new Date('2026-10-07T18:00:00Z');
const config = buildConfig({ OPENAI_API_KEY: 'test-only', META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN: '1',
  META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN: '1' }, now);

{
  const context = { sourceType: 'account', sourceName: '@wiencafe',
    account: { username: 'wiencafe', accountType: 'merchant', verifiedVienna: true } };
  const item = { id: '18196229761414721', permalink: 'https://www.instagram.com/p/DhAo7Cwx_0r/',
    username: 'other', timestamp: '2026-10-06T12:00:00Z',
    caption: '1+1 Pizza in Wien. Aktion gültig von 06.10.2026 bis 09.10.2026.' };
  const observe = (raw, dailyCoverage = true) => graphPostEvidenceFromEntry({ item: raw, context },
    normalizeGraphMediaItem(raw, context, { ...config, dailyCoverage }, now), now);
  const enrich = post => enrichDealWithInstagramGraphEvidence({ url: item.permalink, sourceAccountType: 'merchant' },
    new Map([[post.postKey, post]]), { now });
  const renamed = observe(item, false);
  assert.equal(renamed.graphAccepted, true);
  assert.deepEqual(renamed.sourceNames, ['@other']);
  assert.equal(enrich(renamed).deal.sourceAccountType, 'unknown');
  assert.equal(currentOriginalOffer(enrich(renamed).deal, now), null);
  const matching = observe({ ...item, username: 'WienCafe' });
  assert.ok(currentOriginalOffer(enrich(matching).deal, now));
  const mismatch = observe(item);
  assert.equal(mismatch.blockingReason, 'source-owner-mismatch');
  assert.equal(mismatch.sourceAccountType, 'unknown');
  assert.equal(enrich(mismatch).blocked, true);
  assert.equal(currentOriginalOffer(enrich(mismatch).deal, now), null);
  const old = observe({ ...item, timestamp: '2026-09-21T11:00:00Z' });
  assert.equal(currentOriginalOffer(enrich(old).deal, now), null);
  assert.equal(buildInstagramGraphEvidencePayload([old], { now }).totalPosts, 0);
  const hashtag = { ...matching, ownerUsername: '', sourceNames: ['#wien'], sourceTypes: ['hashtag'], sourceAccountType: '' };
  for (const sequence of [[renamed, hashtag], [hashtag, renamed]]) {
    const merged = buildInstagramGraphEvidencePayload(sequence, { now });
    assert.equal(enrich(merged.posts[0]).deal.sourceAccountType, 'unknown');
    assert.equal(currentOriginalOffer(enrich(merged.posts[0]).deal, now), null);
  }
  for (const disputed of [mismatch, observe({ ...item, username: 'wiencafe', is_repost: true }),
    observe({ ...item, username: 'wiencafe', caption: 'Repost @abc ' + item.caption })]) {
    if (disputed !== mismatch) {
      assert.equal(disputed.isRepost, true);
      assert.equal(disputed.blockingReason, 'non-original-repost');
    }
    for (const sequence of [[disputed, hashtag], [hashtag, disputed]]) {
      const merged = buildInstagramGraphEvidencePayload(sequence, { now });
      assert.equal(enrich(merged.posts[0]).blocked, true);
      assert.equal(merged.posts[0].graphAccepted, false);
      const later = new Date(+now + 60000);
      const corrected = buildInstagramGraphEvidencePayload([{ ...matching, verifiedAt: later.toISOString() }],
        { now: later, previous: merged });
      assert.deepEqual(corrected.posts[0].sourceNames, ['@wiencafe']);
      assert.equal(enrich(corrected.posts[0]).blocked, false);
    }
  }
}
const ad = { id: '123456789', page_name: 'Test Restaurant', publisher_platforms: ['FACEBOOK'],
  ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=123456789',
  ad_creative_bodies: ['Sonntagsbrunch 9,90 EUR statt 19,90 EUR. 04.10.2026 bis 15.11.2026. Wurlitzergasse 87, 1170 Wien.'],
  ad_delivery_start_time: '2026-10-01T09:00:00Z', _adLibraryActiveCheckedAt: now.toISOString() };
const facebook = normalizeAdLibraryItem(ad, config, now).deal;
assert(facebook, 'Facebook-only consumer offers are discoverable');
assert(hasFreshActiveAdEvidence(facebook, now));
const validated = await validateDealsForSlack([normalizeDeal(facebook, 'meta-instagram')], {
  now, inspectDealUrlHealth: async (url) => ({ ok: true, status: 200, finalUrl: url, contentHints: {} }),
});
assert.equal(validated.allowedDeals.length, 1, 'Facebook evidence survives the central validator');
const invalidEvidence = await validateDealsForSlack([{ ...facebook, pubDate: '2026-09-01T09:00:00Z',
  sourcePublishedAt: '2026-09-01T09:00:00Z', evidence: { ...facebook.evidence, activeAdCheckedAt: '2026-09-01T09:00:00Z' } }], {
  now, inspectDealUrlHealth: async (url) => ({ ok: true, status: 200, finalUrl: url, contentHints: {} }),
});
assert.equal(invalidEvidence.allowedDeals.length, 0, 'Facebook label cannot bypass social freshness');
assert.equal(normalizeAdLibraryItem({ ...ad, publisher_platforms: ['AUDIENCE_NETWORK'] }, config, now).deal, null);
assert.equal(normalizeAdLibraryItem({ ...ad, publisher_platforms: undefined }, config, now).deal, null);
assert.equal(retainMetaOutbox([facebook], [facebook], now).length, 1, 'the same ad on two platforms is one deal');
assert.equal(retainMetaOutbox([], [facebook], now).length, 1);
assert.equal(retainMetaOutbox([], [facebook], new Date(+now + 25 * 3600000)).length, 0, 'retention cannot renew ACTIVE evidence');
assert.equal(retainMetaOutbox([], [facebook], now, new Set([facebook.id])).length, 0);
assert.equal(retainMetaOutbox([], [{ ...facebook, title: 'Jobs in Wien', description: 'Mitarbeiter gesucht, gratis Mittagessen fuer Mitarbeiter' }], now).length, 0);
const organic = { id: 'meta-ig-123', title: 'Gratis Kaffee', description: 'Gratis Kaffee in Wien', pubDate: now.toISOString() };
assert.equal(retainMetaOutbox([], [organic], now).length, 1);
assert.equal(retainMetaOutbox([], [organic], new Date(+now + 8 * 86400000)).length, 0);
assert.equal(retainMetaOutbox([], [{ ...organic, expires: '2026-10-06T20:00:00Z' }], now).length, 0);
assert.equal(retainMetaOutbox([{ ...organic, title: 'Neues belegtes Angebot' }], [organic], now)[0].title, 'Neues belegtes Angebot');

const entry = (id) => ({ item: { id, caption: 'Unser Kaffee-Wochenplan in Wien', timestamp: '2026-10-07T09:00:00Z',
  media_type: 'IMAGE', media_url: `https://scontent.cdninstagram.com/${id}.jpg`, permalink: `https://www.instagram.com/p/${id}/` },
context: { sourceType: 'account', sourceName: 'wiencafe', account: { username: 'wiencafe', verifiedVienna: true, category: 'food' } } });
const mediaOptions = { tools: { tesseract: true, ffmpeg: false },
  analyzeItem: async () => ({ ocrText: 'Zweiter Kaffee gratis in 1070 Wien', assetCount: 1, imageCount: 1, errors: [],
    visionImages: ['data:image/jpeg;base64,AQID'] }),
  classifyOcr: async () => ({ isDeal: true, confidence: 0.95, offerText: 'Zweiter Kaffee gratis in 1070 Wien', exclusion: 'none' }),
};
const first = await enrichInstagramGraphMedia([entry('first'), entry('second'), entry('third')], config, now, mediaOptions);
assert.equal(first.report.analyzed, 1);
assert.equal(first.backlog.length, 2, 'per-run cap defers instead of discarding');
const second = await enrichInstagramGraphMedia([], config, new Date(+now + 3600000), { ...mediaOptions, cache: first.cache, backlog: first.backlog });
assert.equal(second.report.backlogResumed, 2, 'a completely empty next API snapshot still drains the queue');
assert.equal(second.report.analyzed, 1);
assert.equal(second.backlog.length, 1);
const third = await enrichInstagramGraphMedia([], config, new Date(+now + 2 * 3600000), { ...mediaOptions, cache: second.cache, backlog: second.backlog });
assert.equal(third.backlog.length, 0);
const budgeted = await enrichInstagramGraphMedia([entry('budgeted')], { ...config, mediaLlmMaxCallsPerRun: 0 }, now, mediaOptions);
assert.equal(budgeted.report.aiCalls, 0);
assert.equal(budgeted.backlog.length, 1, 'exhausted daily AI budget retains evidence candidates');
const restored = await enrichInstagramGraphMedia([], config, new Date(+now + 3600000), { ...mediaOptions, cache: budgeted.cache, backlog: budgeted.backlog });
assert.equal(restored.report.aiCalls, 1);
assert.equal(restored.backlog.length, 0);
const deferred = await enrichInstagramGraphMedia([entry('deadline')], config, now, { ...mediaOptions, deadline: 0,
  analyzeItem: () => assert.fail('runtime cap must defer expensive work') });
assert.equal(deferred.report.runtimeDeferred, 1);
assert.equal(deferred.backlog.length, 1);
assert.equal(mergeMediaBacklog([], first.backlog, new Date(+now + 8 * 86400000)).entries.length, 0);
const unsafe = entry('safe');
unsafe.item.token = 'secret-do-not-store';
unsafe.item._mediaEvidence = { aiPending: true, visionImages: ['data:image/jpeg;base64,PRIVATE'] };
unsafe.item.thumbnail_url = 'https://scontent.cdninstagram.com/a.jpg?access_token=secret';
unsafe.context.token = 'secret';
unsafe.context.account.secret = 'secret';
const stored = saveMediaBacklog([unsafe], {}, now, config);
assert.equal(stored.length, 1);
assert.doesNotMatch(JSON.stringify(stored), /secret|access_token|data:image|PRIVATE/);
assert.equal(saveMediaBacklog([{ ...entry('evil'), item: { ...entry('evil').item, media_url: 'https://attacker.invalid/photo' } }], {}, now, config).length, 0);
const updated = entry('second'); updated.item.media_url = 'https://scontent.cdninstagram.com/fresh-signed.jpg';
assert.equal(mergeMediaBacklog([updated], first.backlog, now).entries.find((row) => row.item.id === 'second').item.media_url, updated.item.media_url);

const rows = Array.from({ length: 120 }, (_, i) => normalizeSocialAuditCandidate({
  url: `https://www.instagram.com/reel/REVIEW${i}/`, title: 'Gratis Pizza in Wien',
  textSample: 'Diese Woche gratis Pizza in 1070 Wien', pubDate: '2026-10-07T09:00:00Z', reason: 'no-concrete-offer', status: 'rejected',
}, { source: 'meta-instagram', sourceLabel: 'Meta Instagram Graph' }, now));
const all = buildSocialFoodArtifacts({ now, observations: rows, sendAll: true });
assert.equal(all.review.deals.length, 120, 'neither daily nor per-source artifact cap drops eligible candidates');
assert.equal(all.review.policy.maxSlackPostsPerDay, null);
const selection = selectSocialFoodReviewDeals(all.review.deals, { day: '2026-10-07', posted: [{ key: 'instagram:reel:REVIEW0' }] }, { now, sendAll: true });
assert.equal(selection.deals.length, 119, 'unlimited delivery retains posted-key deduplication');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-recall-'));
try {
  const offerId = '17868632664677829';
  const offerUrl = 'https://www.instagram.com/p/HotbowlOffer/';
  const rawCaption = 'Zu jeder Hotbowl gibt es einen Kookie Cat Cookie gratis dazu.';
  const offerDeal = {id: 'meta-ig-' + offerId, url: offerUrl, evidence: {mediaId: offerId}};
  const offerEntry = { entry: { item: { id: offerId, permalink: offerUrl, caption: rawCaption,
    timestamp: '2026-10-07T08:30:00Z' }, context: { sourceType: 'hashtag', sourceName: '#viennafood' } },
  outcome: { deal: offerDeal } };
  const noise = Array.from({length: 120}, (_, i) => ({ entry: { item: {
    id: String(10000000000 + i), permalink: 'https://www.instagram.com/p/NewerNoise' + i + '/',
    timestamp: '2026-10-07T09:00:00Z', caption: 'Allgemeiner Post ohne Angebot',
  }, context: { sourceType: 'hashtag' } }, outcome: { rejection: 'no-concrete-offer' } }));
  const limited = buildInstagramGraphEvidencePayload([offerEntry, ...noise], { now, maxPosts: 100 });
  assert.equal(limited.posts.length, 100, 'retaining accepted captions keeps the original evidence cap');
  const evidence = new Map(limited.posts.map(post => [post.postKey, post]));
  const withCaption = normalizeDeal(enrichDealWithInstagramGraphEvidence(offerDeal, evidence, { now }).deal, 'meta-instagram');
  assert.equal(withCaption.metaGraphCaption, rawCaption, 'a newer raw observation cannot evict source text before central queueing');
  assert.equal(withCaption.ownerUsername, '', 'hashtag evidence cannot supply an unknown merchant identity');

  // A subsequent producer can retain an authoritative withdrawal even after its
  // accepted row is no longer in the upstream outbox and raw postings fill the cap.
  fs.writeFileSync(path.join(tmp, 'deals.json'), JSON.stringify({ deals: [offerDeal] }));
  const references = loadInstagramGraphEvidenceReferences(tmp);
  const later = new Date(+now + 60000);
  const withdrawn = { ...offerEntry, outcome: { rejection: 'offer-expired' } };
  const concurrentEvidence = buildInstagramGraphEvidencePayload([withdrawn, ...noise], {
    now: later, previous: limited, references, maxPosts: 200,
  });
  const oldObservation = evidence.get(concurrentEvidence.posts.find(post => post.mediaId === offerId).postKey);
  assert.ok(concurrentEvidence.posts.length > 100);
  const retainedEvidence = buildInstagramGraphEvidencePayload([oldObservation], {
    now: later, previous: concurrentEvidence, references, maxPosts: 100,
  });
  assert.equal(retainedEvidence.posts.length, 100, 'the next producer restores the cap after concurrent writes');
  const blocked = retainedEvidence.posts.find(post => post.mediaId === offerId);
  assert.equal(blocked?.blockingReason, 'offer-expired');
  assert.equal(blocked?.graphAccepted, false);
  assert.equal(blocked?.verifiedAt, later.toISOString());
  assert.ok(retainedEvidence.posts.every((post, i, allPosts) => i === 0
    || Date.parse(allPosts[i - 1].sourcePublishedAt) >= Date.parse(post.sourcePublishedAt)));
  const mismatched = loadInstagramGraphEvidenceReferences(tmp, [{ ...offerDeal, evidence: { mediaId: '17868632664677828' } }]);
  assert.equal(buildInstagramGraphEvidencePayload([withdrawn, ...noise], {
    now: later, references: mismatched, maxPosts: 100,
  }).posts.some(post => post.mediaId === offerId), false, 'a conflicting media identity grants no retention priority');
  const afterAgeLimit = buildInstagramGraphEvidencePayload([], {
    now: new Date(+now + 15 * 86400000), previous: retainedEvidence, references, maxPosts: 100,
  });
  assert.equal(afterAgeLimit.posts.length, 0, 'references do not extend evidence freshness or the original age limit');

  const reviewPath = path.join(tmp, 'review.json');
  fs.writeFileSync(reviewPath, JSON.stringify(all.review));
  const retained = buildAndWriteSocialFoodAudit({ docsDir: tmp, reviewPath, now, sourceSpecs: [], sendAll: true });
  assert.equal(retained.review.deals.length, 120, 'empty collector snapshots cannot erase unsent review candidates');
  fs.writeFileSync(path.join(tmp, 'report.json'), JSON.stringify({ candidateAudit: [{
    url: rows[0].url, title: 'Gratis Pizza in Wien', textSample: 'Gratis Pizza in Wien', pubDate: now.toISOString(), reason: 'giveaway', status: 'rejected',
  }] }));
  const revised = buildAndWriteSocialFoodAudit({ docsDir: tmp, reviewPath, now, sendAll: true,
    sourceSpecs: [{ key: 'meta-instagram', report: 'report.json', output: 'pending.json' }] });
  assert.equal(revised.review.deals.length, 119, 'new hard rejection supersedes previous review candidate');
  const expired = buildAndWriteSocialFoodAudit({ docsDir: tmp, reviewPath, sourceSpecs: [], now: new Date(+now + 8 * 86400000), sendAll: true });
  assert.equal(expired.review.deals.length, 0);

  const env = { META_AD_LIBRARY_ACCESS_TOKEN: 'test', META_AD_LIBRARY_SEARCH_TERMS: 'Wien Brunch',
    META_INSTAGRAM_MAX_RETRIES: '0', META_INSTAGRAM_OUTPUT_ALL_VERIFIED: '1',
    META_INSTAGRAM_OUTPUT_PATH: path.join(tmp, 'output.json'), META_INSTAGRAM_REPORT_PATH: path.join(tmp, 'scan-report.json'),
    META_INSTAGRAM_STATE_PATH: path.join(tmp, 'state.json'), META_INSTAGRAM_GRAPH_EVIDENCE_PATH: path.join(tmp, 'graph.json') };
  const paths = { watchlistPath: path.join(tmp, 'none'), registryPath: path.join(tmp, 'none'), candidatePaths: [] };
  await runMetaInstagramCollector({ env, paths, now, fetchImpl: async () => Response.json({ data: [ad] }) });
  const empty = await runMetaInstagramCollector({ env, paths, now, fetchImpl: async () => Response.json({ data: [] }) });
  assert.equal(empty.payload.deals.length, 1, 'collector outbox persists across successful empty scans');
  const rejected = await runMetaInstagramCollector({ env, paths, now, fetchImpl: async () => Response.json({ data: [{ ...ad, ad_creative_bodies: ['Gratis Kebab in Wien am 05.10.2026'] }] }) });
  assert.equal(rejected.payload.deals.length, 0, 'new expiry evidence invalidates a retained ad');
  const graphConfig = { ...buildConfig({ ...env, INSTAGRAM_ACCESS_TOKEN: 'test-graph', INSTAGRAM_USER_ID: '123',
    META_INSTAGRAM_ACCOUNTS: 'testrestaurant', META_INSTAGRAM_MAX_ACCOUNTS_PER_RUN: '1',
    META_INSTAGRAM_MAX_GRAPH_REQUESTS: '1' }, now), hashtags: [], adLibraryToken: '' };
  const rescuedEntry = entry('rescued');
  rescuedEntry.item.caption = 'Gratis Kaffee in Wien am 08.10.2026, Neubaugasse 9, 1070 Wien';
  const rescued = await runMetaInstagramCollector({ env, config: graphConfig, paths, now,
    scanStatePath: path.join(tmp, 'scan.json'), peerScanStatePath: path.join(tmp, 'peer.json'),
    fetchImpl: async () => Response.json({ error: { message: 'Temporary failure', code: 2 } }, { status: 503 }),
    enrichGraphMedia: async () => ({ entries: [rescuedEntry], cache: {}, backlog: [], report: { aiCalls: 0 } }),
  });
  assert.equal(rescued.shouldFail, true, 'API failure remains observable');
  assert.equal(rescued.payload.deals.length, 1, 'successfully rescued backlog is retained even if all API sources failed');
  assert.equal(JSON.parse(fs.readFileSync(env.META_INSTAGRAM_OUTPUT_PATH, 'utf8')).deals.length, 1);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log('Meta recall: Facebook evidence, durable queues, bounded media work, uncapped eligible review and retained outbox passed');
