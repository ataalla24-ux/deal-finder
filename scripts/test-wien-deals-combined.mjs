import assert from 'node:assert/strict';

import { buildWienCombinedPipelineReport, runWienDealsCombined, orderCombinedHashtags } from '../scraper/wien-deals-combined.js';

const tags = ['wien', 'vienna', 'viennafood', 'wienevents', 'wienergastro', 'essenwien', 'viennaeats'];
const emptyStore = { get: () => ({}) };
const ordered = orderCombinedHashtags(tags, emptyStore);
assert.deepEqual(ordered.slice(0, 3), ['viennafood', 'wienergastro', 'wien']);
assert.deepEqual(new Set(ordered), new Set(tags), 'keep broader discovery tags');
assert.equal(ordered.length, tags.length);
const recentStore = { get: key => ['hashtag:viennafood', 'hashtag:wienergastro', 'hashtag:wien'].includes(key)
  ? { checkpoint: { lastAttemptAt: '2026-10-20T12:00:00Z' } } : {} };
assert.deepEqual(orderCombinedHashtags(tags, recentStore).slice(0, 3), ['essenwien', 'viennaeats', 'vienna']);

const now = new Date('2026-08-22T12:00:00.000Z');
const freshTimestamp = '2026-08-21T10:00:00.000Z';
const oldTimestamp = '2025-08-21T10:00:00.000Z';

async function fetchImpl(url) {
  const parsed = new URL(url);
  if (parsed.pathname.endsWith('/ig_hashtag_search')) {
    if (parsed.searchParams.get('q') === 'missingtag') {
      return new Response(JSON.stringify({
        error: { code: 24, message: 'The requested resource does not exist' },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: [{ id: `tag-${parsed.searchParams.get('q')}` }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (parsed.pathname.includes('/recent_media') && /children\{/.test(String(parsed.searchParams.get('fields') || ''))) {
    return new Response(JSON.stringify({
      error: { code: 100, message: '(#100) Please read documentation for supported fields.' },
    }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  if (parsed.pathname.includes('/tag-heavyhashtag/recent_media')) {
    if (Number(parsed.searchParams.get('limit')) > 15) {
      return new Response(JSON.stringify({
        error: { code: 1, message: "Please reduce the amount of data you're asking for, then retry your request" },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return Response.json({ data: [] });
  }
  if (parsed.pathname.includes('/tag-alwaysheavy/recent_media')) {
    if (String(parsed.searchParams.get('fields') || '').includes('media_url')) {
      return new Response(JSON.stringify({
        error: { code: 1, message: "Please reduce the amount of data you're asking for, then retry your request" },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return Response.json({ data: [] });
  }
  if (parsed.pathname.includes('/tag-gratiswien/recent_media')) {
    const requestedFields = String(parsed.searchParams.get('fields') || '').split(',');
    assert.equal(requestedFields.includes('username'), false, 'hashtag media must not request unsupported username');
    assert.equal(requestedFields.includes('media_url'), true, 'hashtag media must include image evidence');
    assert.doesNotMatch(parsed.searchParams.get('fields') || '', /children\{/);
    return new Response(JSON.stringify({
      data: [
        {
          id: 'fresh-deal',
          caption: 'Nur in 1070 Wien: zweiter Kaffee gratis, gültig 21.–25. August 2026.',
          permalink: 'https://www.instagram.com/p/DcCombinedFresh/',
          timestamp: freshTimestamp,
          username: 'testcafe',
        },
        {
          id: 'image-only-deal',
          caption: 'Unser neuer Wochenplan #wien',
          permalink: 'https://www.instagram.com/p/DcCombinedImageOnly/',
          timestamp: freshTimestamp,
          media_type: 'IMAGE',
          media_url: 'https://cdn.example/image-only.jpg',
        },
        {
          id: 'image-giveaway',
          caption: 'Gewinnspiel: Gewinne einen gratis Brunch in Wien.',
          permalink: 'https://www.instagram.com/p/DcCombinedGiveaway/',
          timestamp: freshTimestamp,
          media_type: 'IMAGE',
          media_url: 'https://cdn.example/giveaway.jpg',
        },
        {
          id: 'old-image-only',
          caption: 'Unser Wochenplan #wien',
          permalink: 'https://www.instagram.com/p/DcCombinedOldImage/',
          timestamp: oldTimestamp,
          media_type: 'IMAGE',
          media_url: 'https://cdn.example/old-image.jpg',
        },
        {
          id: 'old-deal',
          caption: 'Nur in 1070 Wien: zweiter Kaffee gratis.',
          permalink: 'https://www.instagram.com/p/OldCombinedDeal/',
          timestamp: oldTimestamp,
          username: 'testcafe',
        },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (parsed.pathname.includes('/tag-zweittag/recent_media')) {
    return Response.json({
      data: [{
        id: 'image-only-deal',
        caption: 'Unser neuer Wochenplan #wien',
        permalink: 'https://www.instagram.com/p/DcCombinedImageOnly/',
        timestamp: freshTimestamp,
        media_type: 'IMAGE',
        media_url: 'https://cdn.example/image-only.jpg',
      }],
    });
  }
  return new Response(JSON.stringify({ data: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const result = await runWienDealsCombined({
  now,
  fetchImpl,
  write: false,
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'test-token',
    INSTAGRAM_USER_ID: '17840000000000000',
    META_GRAPH_VERSION: 'v26.0',
    WIEN_COMBINED_GRAPH_HASHTAGS: 'gratiswien,missingtag,zweittag,heavyhashtag,alwaysheavy',
    OPENAI_API_KEY: 'test-openai-key',
  },
  enrichGraphMedia: async (entries, config, clock, options) => {
    assert.equal(options.prioritizeOffers, true);
    assert.deepEqual(entries.map((entry) => entry.item.id), ['image-only-deal']);
    entries[0].item._mediaEvidence = {
      analyzedAt: now.toISOString(),
      ocrText: '',
      visionImageCount: 1,
      ai: {
        isDeal: true,
        confidence: 0.96,
        offerText: 'Zweiter Kaffee gratis',
        locationText: 'Neubaugasse 12, 1070 Wien',
        validityText: 'Gültig bis 25. August 2026',
        exclusion: 'none',
      },
    };
    return {
      entries,
      cache: { 'image-only-deal': entries[0].item._mediaEvidence },
      report: {
        status: 'ok',
        eligible: 1,
        selected: 1,
        cached: 0,
        analyzed: 1,
        withOcrText: 0,
        withVisionImages: 1,
        aiCalls: 1,
        visionCalls: 1,
        aiAccepted: 1,
        errors: [],
      },
    };
  },
});

assert.equal(result.payload.totalDeals, 2);
const captionDeal = result.payload.deals.find((deal) => deal.url.endsWith('/DcCombinedFresh/'));
const imageDeal = result.payload.deals.find((deal) => deal.url.endsWith('/DcCombinedImageOnly/'));
assert.ok(captionDeal);
assert.ok(imageDeal, 'a fresh image-only offer must be recovered');
assert.equal(captionDeal.pubDate, freshTimestamp);
assert.equal(captionDeal.pubDateSource, 'instagram-graph-timestamp');
assert.equal(captionDeal.validUntil, '2026-08-25T23:59:59.999Z');
assert.equal(imageDeal.validUntil, '2026-08-25T23:59:59.999Z');
assert.equal(result.report.rejectionReasons['post-too-old'], 1);
assert.equal(result.report.rejectionReasons['excluded-promotion-type'], 1);
assert.equal(result.report.rejectionReasons['no-concrete-offer'], 1);
assert.equal(result.report.rescueEligible, 1);
assert.equal(result.report.rescuedDeals, 1);
assert.equal(result.report.uniquePosts, 5, 'the same Graph post found by two hashtags is analyzed once');
assert.equal(result.report.mediaEvidence.visionCalls, 1);
assert.equal(result.report.candidateAudit.length, 5);
assert.equal(result.report.candidateAudit.filter((row) => row.status === 'collector-accepted').length, 2);
assert.equal(result.report.candidateAudit.find((row) => row.id === 'image-only-deal')?.mediaEvidence.ai.isDeal, true);
assert.equal(result.report.status, 'healthy');
assert.equal(result.report.sources.find((source) => source.hashtag === 'missingtag')?.status, 'not-found');
assert.equal(result.report.sources.find((source) => source.hashtag === 'gratiswien')?.mediaFieldMode, 'media-url');
assert.equal(result.report.sources.find((source) => source.hashtag === 'heavyhashtag')?.mediaLimit, 15);
assert.equal(result.report.sources.find((source) => source.hashtag === 'alwaysheavy')?.mediaFieldMode, 'basic');
assert.equal(result.report.sources.find((source) => source.hashtag === 'alwaysheavy')?.mediaLimit, 10);

const degraded = await runWienDealsCombined({
  now,
  fetchImpl,
  write: false,
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'test-token',
    INSTAGRAM_USER_ID: '17840000000000000',
    META_GRAPH_VERSION: 'v26.0',
    WIEN_COMBINED_GRAPH_HASHTAGS: 'gratiswien',
    OPENAI_API_KEY: 'test-openai-key',
  },
  enrichGraphMedia: async () => {
    throw new Error('OpenAI temporarily unavailable');
  },
});
assert.equal(degraded.payload.totalDeals, 1, 'caption deals survive a media-analysis outage');
assert.equal(degraded.report.status, 'degraded');
assert.match(degraded.report.mediaEvidence.errors.join(' '), /OpenAI temporarily unavailable/);

const quotaDeferred = await runWienDealsCombined({
  now,
  write: false,
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'test-token',
    INSTAGRAM_USER_ID: '17840000000000000',
    WIEN_COMBINED_GRAPH_HASHTAGS: 'firsttag,secondtag',
  },
  fetchImpl: async (url) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get('q') === 'secondtag') {
      throw Object.assign(new Error('Shared quota paused'), { code: 'SCAN_BUDGET' });
    }
    if (parsed.pathname.endsWith('/ig_hashtag_search')) {
      return Response.json({ data: [{ id: 'firsttag' }] });
    }
    return Response.json({ data: [{
      id: 'partial-caption-deal',
      caption: 'Nur in 1070 Wien: zweiter Kaffee gratis, gueltig bis 25. August 2026.',
      permalink: 'https://www.instagram.com/p/PartialCaptionDeal/',
      timestamp: freshTimestamp,
    }] });
  },
});
assert.equal(quotaDeferred.payload.totalDeals, 1, 'verified deals survive a later shared-quota pause');
assert.equal(quotaDeferred.report.status, 'degraded', 'partial collection must not report healthy');
assert.equal(quotaDeferred.report.budgetDeferred, true);
assert.equal(quotaDeferred.payload.meta.budgetDeferred, true);
assert.equal(quotaDeferred.report.sources.at(-1).status, 'deferred');

const original = quotaDeferred.payload.deals[0];
const priorUnknown = {
  ...original, id: 'previous-current', url: 'https://www.instagram.com/p/PreviousCurrent/',
  expires: '2026-08-23T07:00:00.000Z', validUntil: '2026-08-23T07:00:00.000Z',
  expirySource: 'short-review-ttl', expiryKind: 'review-ttl',
  evidence: { ...original.evidence, mediaId: 'previous-current', sourceName: '#secondtag' },
};
const previous = { source: 'wien-combined', deals: [
  priorUnknown,
  { ...priorUnknown, url: 'https://instagram.com/p/PreviousCurrent/?igsh=fixture' },
  { ...priorUnknown, url: 'https://instagram.com/p/ExpiredReview/', expires: '2026-08-22T11:59:59.000Z',
    evidence: { ...priorUnknown.evidence, mediaId: 'expired' } },
  { ...priorUnknown, url: 'https://instagram.com/p/StaleOriginal/', expires: '2026-08-30T00:00:00.000Z', sourcePublishedAt: '2026-08-18T12:00:00.000Z',
    evidence: { ...priorUnknown.evidence, mediaId: 'stale' } },
  { ...priorUnknown, url: 'https://instagram.com/p/ReplacedCurrent/', evidence: { ...priorUnknown.evidence, mediaId: 'withdrawn' } },
  original,
] };
const retainedPartial = await runWienDealsCombined({ now, write: false, previousPayload: previous,
  env: { INSTAGRAM_ACCESS_TOKEN: 'test-token', INSTAGRAM_USER_ID: '123', WIEN_COMBINED_GRAPH_HASHTAGS: 'firsttag,secondtag' },
  fetchImpl: async url => {
    const target = new URL(url);
    if (target.searchParams.get('q') === 'secondtag') return Response.json({ error: { code: 4 } }, { status: 429 });
    if (target.pathname.endsWith('/ig_hashtag_search')) return Response.json({ data: [{ id: 'firsttag' }] });
    return Response.json({ data: [{ id: original.evidence.mediaId, permalink: original.url, timestamp: freshTimestamp,
      caption: 'Nur in 1070 Wien: zweiter Kaffee gratis, gueltig bis 25. August 2026.' },
    { id: 'withdrawn', permalink: 'https://instagram.com/p/WithdrawnNow/', timestamp: freshTimestamp, caption: 'Dieses Angebot wurde zurückgezogen.' }] });
  },
});
assert.equal(retainedPartial.report.retainedPreviousDeals, 1);
assert.equal(retainedPartial.payload.totalDeals, 2);
assert.deepEqual(retainedPartial.payload.deals[1], priorUnknown, 'carry over the proven original timestamps, not a new TTL');
assert.equal(buildWienCombinedPipelineReport(retainedPartial).counts.acceptedDeals, 1);

const requestedTags = [];
const noCallsLeft = await runWienDealsCombined({
  now, write: false,
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'test-token', INSTAGRAM_USER_ID: '17840000000000000',
    WIEN_COMBINED_GRAPH_HASHTAGS: tags.join(','), WIEN_COMBINED_MAX_GRAPH_REQUESTS: '1',
  },
  fetchImpl: async url => {
    const parsed = new URL(url);
    requestedTags.push(parsed.searchParams.get('q'));
    return Response.json({ data: [{ id: 'food' }] });
  },
});
assert.equal(noCallsLeft.payload, null, 'a fully deferred run has no replacement pending artifact');
assert.equal(noCallsLeft.report.status, 'deferred');
assert.equal(noCallsLeft.report.sources.length, tags.length, 'report remaining sources as deferred');
const deferReport = buildWienCombinedPipelineReport(noCallsLeft, { startedAt: now, finishedAt: now });
assert.equal(deferReport.status, 'deferred');
assert.equal(deferReport.counts.acceptedDeals, 0);
assert.equal(deferReport.diagnostics.skipImmediateDispatch, true);
assert(!deferReport.errors.some((entry) => entry.includes('zero posts')), 'do not invent an empty API response for budget deferral');
assert.deepEqual(requestedTags, ['viennafood'], 'actual collector uses food-first order without raising the budget');

const cacheOnly = await runWienDealsCombined({
  now, write: false,
  previousPayload: { deals: [original, { ...priorUnknown,
    url: 'https://www.instagram.com/p/CacheNegative/', evidence: { ...priorUnknown.evidence, mediaId: 'negative' } },
  { ...original, url: 'https://www.instagram.com/p/CacheNewDeadline/', evidence: { ...original.evidence, mediaId: 'shortened' } }] },
  env: {
    INSTAGRAM_ACCESS_TOKEN: 'test-token', INSTAGRAM_USER_ID: '123',
    WIEN_COMBINED_GRAPH_HASHTAGS: 'uncached,peerfresh',
  },
  scanState: { scope: 'v26.0:123', sources: { 'hashtag:peerfresh': { updatedAt: now.toISOString(), rows: [{
    id: 'fresh-cache', caption: 'Nur in 1070 Wien: zweiter Kaffee gratis, gueltig bis 25. August 2026.',
    permalink: 'https://www.instagram.com/p/PartialCaptionDeal/', timestamp: freshTimestamp,
  }, { id: 'fresh-cache-media', caption: 'Wien',
    permalink: 'https://www.instagram.com/p/CacheRescueMedia/', timestamp: freshTimestamp, media_type: 'IMAGE',
    media_url: 'https://scontent.cdninstagram.com/cached.jpg',
  }, { id: 'negative', caption: 'Step-by-step recipe: Ingredients für Kaffee in Wien.',
    permalink: 'https://www.instagram.com/p/CacheNegative/', timestamp: freshTimestamp,
  }, { id: 'shortened', caption: 'Nur in 1070 Wien: zweiter Kaffee gratis, gueltig bis 23. August 2026.',
    permalink: 'https://www.instagram.com/p/CacheNewDeadline/', timestamp: freshTimestamp,
  }] } } },
  fetchImpl: async (url) => {
    assert.equal(new URL(url).searchParams.get('q'), 'uncached');
    throw Object.assign(new Error('Shared quota paused'), { code: 'SCAN_BUDGET', quotaReason: 'budget' });
  },
  enrichGraphMedia: async () => assert.fail('additional reused rows must not create extra media or AI calls'),
});
assert.equal(cacheOnly.payload.totalDeals, 1);
assert.deepEqual(cacheOnly.payload.deals, [original], 'positive cache keeps its original terms; a cached contradiction vetoes carryover');
assert.equal(cacheOnly.report.retainedPreviousDeals, 1);
assert(cacheOnly.rejected.some(({ deal, reason }) => deal.id === 'negative' && reason === 'non-offer-content'));
assert(cacheOnly.rejected.some(({ deal, reason }) => deal.id === 'shortened' && reason === 'cached-source-changed'));
assert.equal(cacheOnly.report.cachedGraphPosts, 4);
assert.equal(cacheOnly.report.sources[1].coverage.cacheHit, true);
assert.equal(buildWienCombinedPipelineReport(cacheOnly).diagnostics.skipImmediateDispatch, true);

const accessFixture = { now, write: false, env: {
  INSTAGRAM_ACCESS_TOKEN: 'test-token', INSTAGRAM_USER_ID: '123', WIEN_COMBINED_GRAPH_HASHTAGS: 'austriatesting',
} };
await assert.rejects(() => runWienDealsCombined({ ...accessFixture, fetchImpl: async () =>
  Response.json({ error: { code: 190, message: 'Invalid OAuth access token' } }, { status: 401 }),
}), /Invalid OAuth/);
await assert.rejects(() => runWienDealsCombined({ ...accessFixture, fetchImpl: async () => {
  throw Object.assign(new Error('GitHub quota storage permission failure'), { code: 'SCAN_BUDGET', quotaReason: 'unavailable' });
} }), /quota storage permission failure/);
const providerPaused = await runWienDealsCombined({ ...accessFixture, fetchImpl: async () =>
  Response.json({ error: { code: 4, message: 'Application request limit reached' } }, { status: 400 }),
});
assert.equal(providerPaused.report.status, 'deferred', 'an actual Meta throttle is separate from an authorization failure');

console.log('wien deals combined tests passed');
