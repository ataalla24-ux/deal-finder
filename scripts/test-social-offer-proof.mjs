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

test('an identical account read, named merchant and website can bind an unresolved hashtag as original only', () => {
  const source = 'Bei Nordstern gibt es 20 % auf das Menü. Reservierung auf nordstern-restaurant.at.';
  const make = text => {
    const { deal, latest } = fixture({ brand:'Nordstern', originSource:'Meta Instagram Hashtag API',
      sourceAccountType:'unknown', ownerUsername:'', metaGraphCaption:text, caption:text,
      evidence:{ mediaId:media, sourceType:'hashtag', sourceName:'#wien', entityResolution:{ resolutionMethod:'unresolved-owner' } } });
    latest.ownerUsername = 'nordstern.restaurant';
    latest.sourceNames = ['#wien','@nordstern.restaurant'];
    return {deal,latest};
  };
  const { deal, latest } = make(source), original = structuredClone({deal,latest});
  const result = socialOfferProof(deal, { now, latest });
  assert.equal(result.level, 'original');
  assert.equal(result.verifiedAt, deal.metaGraphVerifiedAt);
  assert.deepEqual({deal,latest}, original);
  for (const change of [{sourceTypes:['account']}, {sourceNames:['@nordstern.restaurant','#anderes']},
    {mediaId:'1234567890111'}, {sourceAccountType:'creator'}, {isRepost:true}, {caption:source+'!'},
    {verifiedAt:'2026-12-08T17:00:00Z'}, {...ageBlock}]) partial(deal,{...latest,...change});
  for (const change of [{approvedExpiryEvidence:null}, {ownerUsername:'anderes'}, {scoutUsername:'infos'},
    {metaGraphIsRepost:undefined}, {evidence:{...deal.evidence,mediaId:''}}]) partial({...deal,...change},latest);
  for (const text of [source+' @another', source.replace('.at.', '.at.invalid'), source.replace('Bei Nordstern','Bei Stern'),
    source.replace('nordstern-restaurant.at','anderes.at'), source+' Kooperation']) {
    const example=make(text);
    partial(example.deal,example.latest);
  }
});

test('missing role requires a matching direct account and verified original references, and never revives expired posts', () => {
  const username = 'beispielwien', checkedAt = '2026-12-08T16:25:19.331Z';
  const record = { status:'verified-meta-graph', checkedAt, ownerUsername:username };
  const {deal,latest} = fixture({ sourceAccountType:undefined, brand:'Beispielwien', ownerUsername:username,
    evidence:{originalPost:{...record,url,captionSample:caption}},
    postVerification:{...record,originalPostUrl:url} });
  latest.ownerUsername = username;
  latest.sourceNames = ['@'+username];
  latest.sourceTypes = ['account'];
  assert.equal(socialOfferProof(deal,{now,latest}).level,'original');
  partial(deal,undefined);
  partial({...deal,postVerification:null},latest);
  partial({...deal,evidence:{originalPost:{...deal.evidence.originalPost,captionSample:caption+'!'}}},latest);
  partial({...deal,postVerification:{...deal.postVerification,ownerUsername:'other'}},latest);
  partial(deal,{...latest,graphAccepted:false});
  assert.equal(socialOfferProof(deal,{now:new Date('2026-12-28T12:00:00Z'),latest}).level,'partial');
});

test('an age flag does not mask a creator post or unchecked OCR, and unknown repost status stays unresolved', () => {
  const {deal,latest} = fixture();
  for (const [change,reason] of [
    [{sourceAccountType:'creator'},'instagram-creator-not-merchant'],
    [{sourceAccountType:'discovery'},'instagram-creator-not-merchant'],
    [{metaGraphOcrText:'nur Jänner'},'instagram-media-needs-review'],
    [{metaGraphIsRepost:undefined},'instagram-repost-status-unverified'],
    [{metaGraphIsRepost:true},'instagram-blocked-or-repost'],
    [{metaGraphRejection:'missing-vienna-evidence'},'instagram-vienna-unconfirmed'],
  ]) {
    const result = socialOfferProof({...deal,...change}, {now,latest:{...latest,...ageBlock}});
    assert.equal(result.reason,reason);
    assert.equal(result.level,'partial');
  }
  const future = fixture({metaGraphCaption:'Vom 15.12.2026 bis zum 27.12.2026 gibt es eine Kinderspeise gratis.'});
  assert.equal(socialOfferProof(future.deal,{now,latest:future.latest}).level,'original');
});

test('rotated Graph account corroboration is bound to the exact approved card and yields only original proof', async () => {
  // Retain no second copy of the social post. Always exercise impersonation,
  // and replay the historic card only while its reviewed version is in the feed.
  const id = 'instagram-ai-d0f02774b0df';
  const imposter = fixture({id,ownerUsername:''});
  partial(imposter.deal,undefined);
  const {readFileSync} = await import('node:fs');
  const {createHash} = await import('node:crypto');
  const d = JSON.parse(readFileSync(new URL('../docs/deals.json',import.meta.url))).deals.find(row => row.id===id);
  if (!d || createHash('sha256').update(JSON.stringify(d)).digest('hex')
    !== 'b92bbe6520779703b61a3ca55815054cae0e1cf49822bea4ed0373e404e7e9e5') return;
  const at = new Date('2026-12-27T23:15:00Z');
  const check = (patch,latest,clock=at) => socialOfferProof({...d,...patch},{now:clock,latest});
  const result = check({});
  assert.equal(result.reason,'instagram-archived-merchant-original');
  assert.equal(result.level,'original');
  assert.equal(result.sourceHash,'1584ca3f5971d330eda8a61149975d246c897f7779d7702377144107cef50b12');
  assert.equal(createHash('sha256').update(d.metaGraphCaption).digest('hex'), result.sourceHash);
  assert.equal(check({},undefined,new Date('2026-12-15T07:25:02.966Z')).level,'partial');
  assert.equal(check({},undefined,new Date('2027-02-01T12:00:00Z')).level,'partial');
  for (const patch of [{description:d.description+'!'}, {title:d.title+'!'}, {conditions:'Neukunden'},
    {validUntil:'2027-02-01'}, {approvedAt:'2026-12-02T19:23:15.578Z'}, {price:9}, {metaGraphIsRepost:true},
    {metaGraphCaption:d.metaGraphCaption+'!'}, {scoutUsername:'somebody'}]) assert.equal(check(patch).level,'partial');
  for (const latest of [{isRepost:true},{graphAccepted:false,blockingReason:'restricted'},{}])
    assert.equal(check({},latest).level,'partial');
});
