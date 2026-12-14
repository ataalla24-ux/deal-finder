import assert from 'node:assert/strict';
import test from 'node:test';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { socialOfferProof } from './social-offer-proof.mjs';

const now = new Date('2026-12-14T12:00:00Z');
const approvedAt = '2026-12-08T20:55:14.000Z';
const caption = 'Bei Beispiel Wien jeden Sonntag bis Ende Dezember eine Kinderspeise gratis.';
const owner = 'beispiel.wien';
const media = '17985483531004896';
const url = 'https://www.instagram.com/p/DgfikGWMXMf/';
const ageBlock = { graphAccepted: false, graphRejection: 'post-too-old', blockingReason: 'post-too-old' };

function fixture(changes = {}) {
  const deal = {
    id: 'meta-ig-' + media, brand: 'Beispiel Wien', url, approvedAt,
    pipelineLifecycle: { stage: 'published', manualDecision: 'approved', manualDecisionAt: approvedAt,
      publishedAt: '2026-12-08T20:56:00Z' },
    ownerUsername: owner, sourceAccountType: 'merchant', merchantUsername: '',
    sourcePublishedAt: '2026-12-03T16:17:47.000Z', sourcePublishedAtSource: 'url.instagramShortcode',
    metaGraphCaption: caption, metaGraphOcrText: '', metaGraphAccepted: true, metaGraphIsRepost: false,
    metaGraphVerified: true, metaGraphVerifiedAt: '2026-12-08T16:25:19.331Z', metaGraphMediaId: media,
    evidence: { mediaId: media }, expiryKind: 'recurring', validUntil: '2026-12-27',
    expires: '2026-12-27T16:00:00Z', validity: { status: 'ok', expiryDate: '2026-12-27', reasons: [] }, ...changes,
  };
  deal.approvedExpiryEvidence = captureApprovedExpiryEvidence(deal, { now, sourceText: deal.metaGraphCaption, verifiedAt: approvedAt });
  const latest = {
    url, postKey: 'instagram:DgfikGWMXMf', caption: deal.metaGraphCaption, ocrText: '', mediaId: media,
    isRepost: false, ownerUsername: owner, sourceAccountType: 'merchant', mediaProductType: 'FEED',
    sourceTypes: ['hashtag', 'account'], sourceNames: ['#wien', '@' + owner],
    graphAccepted: true, graphRejection: '', blockingReason: '',
    sourcePublishedAt: '2026-12-03T16:18:05.000Z', sourcePublishedAtSource: 'instagram-graph-timestamp',
    verifiedAt: '2026-12-14T11:00:00.000Z',
  };
  return { deal, latest };
}
function partial(deal, latest) {
  const result = socialOfferProof(deal, { now, latest });
  assert.equal(result.level, 'partial', result.reason);
  assert.equal(result.text, undefined);
  assert.equal(result.sourceHash, undefined);
}

test('direct unchanged account read within 24h and intact receipt can bridge missing aliases without mutation', () => {
  const { deal, latest } = fixture({ ownerUsername: '' });
  const snapshot = structuredClone({ deal, latest });
  const result = socialOfferProof(deal, { now, latest });
  assert.equal(result.level, 'current');
  assert.equal(result.verifiedAt, latest.verifiedAt);
  assert.equal(result.text, caption);
  assert.equal(result.sourceHash, deal.approvedExpiryEvidence.sourceHash);
  assert.deepEqual({ deal, latest }, snapshot);
  assert.equal(socialOfferProof(deal, { now, latest: { ...latest, verifiedAt: '2026-12-13T12:00:00Z' } }).level, 'current');
  assert.equal(socialOfferProof(deal, { now, latest: { ...latest, verifiedAt: '2026-12-13T11:59:59Z' } }).level, 'original');
  partial(deal, undefined);
  partial({ ...deal, approvedExpiryEvidence: undefined }, latest);
  partial(fixture({ ownerUsername: '', brand: 'Other' }).deal, latest);
  partial(deal, { ...latest, ownerUsername: 'be.ispielwien', sourceNames: ['@be.ispielwien'] });
  const anonymous = fixture({ ownerUsername: '', metaGraphCaption: 'Gratis Kinderspeise im Advent.' });
  partial(anonymous.deal, anonymous.latest);
});

test('the discovery cutoff alone leaves an original, and does not prove availability or expiry', () => {
  const { deal, latest } = fixture();
  const aged = { ...latest, ...ageBlock };
  const result = socialOfferProof(deal, { now, latest: aged });
  assert.equal(result.level, 'original');
  assert.equal(result.reason, 'instagram-discovery-age-only');
  assert.equal(result.verifiedAt, deal.metaGraphVerifiedAt);
  assert.equal(result.sourceHash, deal.approvedExpiryEvidence.sourceHash);
  for (const change of [
    { graphAccepted: true }, { graphRejection: 'offer-expired' }, { blockingReason: '' },
    { blockingReason: 'unknown-error' }, { verifiedAt: '2026-12-09T16:00:00Z' },
  ]) partial(deal, { ...aged, ...change });
  partial(deal, { ...aged, caption: caption + ' Aktion beendet.' });
  partial({ ...deal, metaGraphAccepted: false, metaGraphRejection: 'missing-vienna-evidence' }, aged);
  partial(fixture({ expires: now.toISOString() }).deal, aged);
  partial(fixture({ validUntil: '2026-12-13', validity: { status: 'expired' } }).deal, aged);
  partial(fixture({ validity: { status: 'warning', reasons: ['expired'] } }).deal, aged);
});

test('archived direct Graph account and media can prove a stored original independently of an expiry receipt', () => {
  const { deal, latest } = fixture({ merchantUsername: owner, evidence: { mediaId: media, username: owner } });
  delete deal.approvedExpiryEvidence;
  assert.equal(socialOfferProof(deal, { now }).level, 'original');
  partial({ ...deal, evidence: {} });
  partial({ ...deal, brand: 'Unrelated' });
  partial({ ...deal, metaGraphCaption: '', description: caption, caption });
  partial({ ...deal, metaGraphIsRepost: undefined });
  partial(deal, { ...latest, caption: 'Changed' });
  partial(deal, { ...latest, graphAccepted: false, graphRejection: 'unavailable' });
  assert.equal(socialOfferProof({ url: 'https://example.at/' }, { now }), null);
  partial({ ...deal, url: 'https://www.instagram.com/accounts/login/?next=/p/DgfikGWMXMf/' });
});

test('changed source identity, text or timestamps and contradictory owners veto fallback', () => {
  const { deal, latest } = fixture();
  for (const change of [
    { ownerUsername: 'other' }, { sourceTypes: ['hashtag'] }, { sourceNames: ['#wien'] },
    { sourceNames: ['@' + owner, '@other'] }, { sourceAccountType: 'discovery' }, { isRepost: true },
    { mediaProductType: 'STORY' }, { isReshare: true }, { isOriginal: false }, { ocrText: 'only with coupon' },
    { postKey: 'instagram:other' }, { url: 'https://www.instagram.com/p/DgfikGWMXMF/' },
    { mediaId: '18136682497774774' }, { sourcePublishedAt: '2026-12-04T16:18:05.000Z' },
    { sourcePublishedAtSource: 'observed' }, { verifiedAt: '2026-12-08T16:20:00Z' },
    { verifiedAt: '2026-12-14T12:00:01Z' }, { verifiedAt: 'yesterday' },
  ]) partial(deal, { ...latest, ...change });
  for (const change of [
    { metaGraphVerified: false }, { metaGraphIsRepost: true }, { metaGraphCaption: 'Changed' },
    { caption: 'Changed' }, { metaGraphOcrText: 'Different offer' }, { metaGraphBlockingReason: 'repost' },
    { merchantUsername: 'other' }, { evidence: { entityResolution: { ownerUsername: 'other' } } },
    { evidence: { originalPost: { isReshare: true } } }, { postVerification: { ownerUsername: 'other' } },
    { evidence: { mediaId: '18136682497774774' } }, { id: 'meta-ig-18136682497774774' },
    { approvedAt: '' }, { brand: 'Other' }, { validUntil: '2026-12-28' },
    { pipelineLifecycle: { ...deal.pipelineLifecycle, manualDecision: 'rejected' } },
    { approvedExpiryEvidence: { ...deal.approvedExpiryEvidence, bindingHash: '0'.repeat(64) } },
  ]) partial({ ...deal, ...change }, latest);
});

test('a hashtag, a receipt and even a matching caption do not establish an unknown merchant', () => {
  const { deal, latest } = fixture({ ownerUsername: '', sourceAccountType: 'unknown' });
  partial(deal, { ...latest, ownerUsername: '', sourceAccountType: '', sourceTypes: ['hashtag'], sourceNames: ['#wien'] });
  partial(deal, { ...latest, ownerUsername: 'foodscout' });
  partial(deal, undefined);
});
