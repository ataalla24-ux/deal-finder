import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { providerOfferProof, loadProviderProofContext } from './provider-offer-proof.mjs';

const now = new Date('2026-12-14T11:50:00.000Z');
const at = delta => new Date(+now + delta).toISOString();
const day = 86400000;
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => sha(JSON.stringify(value));
const base = { approvedAt: at(-3 * day), brand: 'Example', title: '1+1 Eintritt', description: 'Zwei Eintritte zum Preis von einem.' };
const proof = (d, context, latest, clock = now) => providerOfferProof(d, { context, latest, now: clock });
function facts(d, record) {
  const receipt = {
    dealId: d.id, kind: 'official-voucher', sourceUrl: d.url, verifiedAt: at(-2 * day),
    dealHash: digest([d.id, d.url, d.brand, d.title, d.description, d.validOn ?? '', d.validFrom ?? '', d.validUntil ?? '', d.expires ?? '']),
    sourceHash: sha('original public offer page'), terms: { pay: 1, receive: 2 }, ...record,
  };
  return { version: 1, records: [{ ...receipt, receiptHash: digest(receipt) }] };
}

test('absent context, approval or booking URL alone cannot establish terms', () => {
  const context = loadProviderProofContext('/nonexistent/offer-check-fixture');
  assert.equal(proof({ ...base, id: 'plain', url: 'https://example.test/' }, context), null);
  const flight = { id: 'flight-example', flight: { bookingUrl: 'https://example.test/', price: { value: 19, checkedAt: at(-1) } } };
  assert.equal(proof(flight, context).level, 'partial');
  assert.equal(proof({ ...base, id: 'gs-5', url: 'https://www.gutscheine.at/shop' }, context).level, 'partial');
  assert.equal(proof({ ...base, id: 'benefit-test' }, context).level, 'partial');
  assert.equal(proof({ ...base, id: 'a', url: 'https://wolt.com/shop', redemption: { verifiedAt: at(-1) } }, context).level, 'partial');
});

test('archived coupon requires exact URL, claims, period, receipt integrity and observation', () => {
  const d = { ...base, id: 'example-coupon', url: 'https://www.gutschein.at/venue/detail', validUntil: '2026-12-31' };
  const ctx = { facts: facts(d) };
  assert.equal(proof(d, ctx).level, 'original');
  for (const change of [{ url: d.url + '/' }, { title: '1+2 Eintritt' }, { description: 'Alles gratis' },
    { brand: 'Other' }, { expires: at(day) }, { validUntil: '2027-01-01' }, { approvedAt: at(1) }, { approvalBlock: true }])
    assert.equal(proof({ ...d, ...change }, ctx).level, 'partial');
  assert.equal(proof(d, ctx, { blockingReason: 'unavailable' }).level, 'partial');
  assert.equal(proof(d, { facts: facts(d, { verifiedAt: at(1) }) }).level, 'partial');
  assert.equal(proof(d, { facts: facts(d, { verifiedAt: at(-1) }) }).level, 'original');
  ctx.facts.records[0].terms.receive = 20;
  assert.equal(proof(d, ctx).level, 'partial');
});

function carrier() {
  const d = { ...base, id: 'benefit-drei-plus-example', url: 'https://www.drei.at/de/dreiplus/ersparnisse/example/' };
  const text = 'Drei Plus. Zwei Eintritte zum Preis von einem.';
  const description = text + '\n\nBerechtigung: Drei Kunden';
  const checkedAt = at(-3600000);
  const row = { ...d, originSource: 'member-benefits-scraper', description, lastCheckedAt: checkedAt,
    carrierProvider: 'drei-plus', evidence: { type: 'official-carrier-benefit', sourceUrl: d.url,
      provider: 'drei-plus', checkedAt, contentHash: sha(description), textSample: text } };
  const cache = { url: d.url, text, hash: sha(text), brand: d.brand, sourceKind: 'official-page-paragraphs',
    parserVersion: 3, checkedAt: at(-2 * 3600000), status: 'verified' };
  const context = { facts: facts(d, { kind: 'official-carrier-benefit', sourceBrand: d.brand, sourceHash: sha(text),
    terms: { membership: 'drei-plus' }, receipt: 'carrier-text' }),
    members: { source: row.originSource, deals: [row] }, maintenance: { entries: { [d.url]: cache } } };
  return { d, context, row, cache };
}

test('Drei uses the actual offer read and never a newer queue timestamp', () => {
  const { d, context, row, cache } = carrier();
  cache.status = 'deferred';
  assert.equal(proof(d, context).level, 'current');
  assert.equal(proof(d, context).verifiedAt, row.evidence.checkedAt);
  context.members.lastUpdated = at(50000);
  assert.equal(proof(d, context, undefined, new Date(+now + day - 3600000)).level, 'original');
  cache.checkedAt = at(-1000);
  assert.equal(proof(d, context).level, 'partial');
  cache.checkedAt = row.evidence.checkedAt;
  assert.equal(proof(d, context).level, 'partial');
});

test('fresh Drei v3 paragraphs require original terms and matching latest source', () => {
  const { d, context, cache } = carrier();
  cache.checkedAt = at(-1);
  const latest = { sourceUrl: d.url, officialText: cache.text, contentHash: cache.hash, verifiedAt: cache.checkedAt };
  assert.equal(proof(d, context, latest).level, 'current');
  assert.equal(proof(d, context, { ...latest, sourceUrl: d.url + 'other' }).level, 'partial');
  for (const change of [{ url: d.url + '?other' }, { sourceKind: 'html' }, { parserVersion: 2 }, { status: 'deferred' },
    { checkedAt: at(1) }, { brand: 'other' }, { hash: sha('other') }, { text: 'Aktion beendet', hash: sha('Aktion beendet') }]) {
    const other = structuredClone(context);
    Object.assign(other.maintenance.entries[d.url], change);
    assert.equal(proof(d, other).level, 'partial');
  }
});

test('a fresh membership record with another merchant or corrupt original never overrides the prior check', () => {
  for (const change of [{ id: 'other' }, { brand: 'other' }, { lastCheckedAt: at(-50) }, { validUntil: '2026-12-30' },
    { description: 'Promo' }, { evidence: {} }, { carrierProvider: 'a1' }]) {
    const { d, context, row } = carrier();
    Object.assign(row, change);
    assert.equal(proof(d, context).level, 'partial');
  }
  const { d, context, row } = carrier();
  context.members.deals.push(row);
  assert.equal(proof(d, context).level, 'partial');
});

test('merchant key is the captured domain, tied to the named merchant, URL and independently re-observed offer card', () => {
  const d = { ...base, id: 'merchant-web-1', originSource: 'vienna-merchant-website', url: 'https://example.test/offers' };
  const e = { source: 'official-merchant-page', sourceUrl: d.url, checkedAt: at(-2 * day), textSample: d.description,
    contentHash: sha(d.description), merchantSourceKey: 'merchant-website:example.test', extractionMethod: 'merchant-card',
    candidateLane: 'merchant-website-review', directoryLead: { name: d.brand, website: 'https://example.test/' } };
  d.evidence = e;
  const row = { ...d, evidence: structuredClone(e) };
  const ctx = { facts: facts(d, { kind: 'official-merchant-card', sourceHash: e.contentHash }),
    merchants: { [d.url]: { status: 'ok', checkedAt: at(-1), deals: [row] } } };
  assert.equal(proof(d, ctx).level, 'original');
  row.evidence.checkedAt = at(-3000);
  assert.equal(proof(d, ctx).level, 'current');
  for (const change of [{ merchantSourceKey: 'merchant-website:example.test.invalid' },
    { directoryLead: { name: d.brand, website: 'https://example.test@other.test' } },
    { directoryLead: { name: 'other', website: 'https://example.test/' } }, { textSample: 'unrelated' }])
    assert.equal(proof({ ...d, evidence: { ...e, ...change } }, ctx).level, 'partial');
  ctx.merchants[d.url].deals = [];
  assert.equal(proof(d, ctx).level, 'partial');
});

test('IKEA needs the exact provider block in addition to the reviewed redemption and period', () => {
  const d = { ...base, id: 'b1-s5vhj5', brand: 'IKEA', title: 'Kaffee gratis',
    description: 'Mit IKEA Family gibt es Kaffee gratis.', url: 'https://www.ikea.com/at/de/ikea-family/benefits/' };
  const checkedAt = at(-3600000), contentHash = sha('IKEA Family Kaffee gratis');
  const review = { dealId: d.id, expectedTitle: d.title, expectedDescription: d.description,
    sourceUrl: d.url, expectedPeriod: { validFrom: '', validOn: '', validUntil: '', expires: '' },
    evidence: [{ url: d.url, sha256: sha('first capture'), verifiedAt: at(-2 * day) }],
    recheck: { kind: 'official-food-page', url: d.url, contentHash },
    verifiedAt: checkedAt, reviewUntil: at(day - 3600000) };
  const ctx = { manifest: { reviews: [review] } };
  assert.equal(proof(d, ctx).level, 'partial');
  const block = { url: d.url, status: 'matched', contentHash, checkedAt };
  ctx.maintenance = { foodRedemptions: { pages: { [d.id]: block } } };
  assert.equal(proof(d, ctx).level, 'current');
  assert.equal(proof(d, ctx, undefined, new Date(+now + day)).level, 'original');
  for (const change of [{ validUntil: '2026-12-31' }, { title: 'Mahlzeit gratis' }, { brand: 'Other' }])
    assert.equal(proof({ ...d, ...change }, ctx).level, 'partial');
  for (const change of [{ status: 'changed' }, { contentHash: sha('different') }, { checkedAt: at(1) }, { url: d.url + '?' }]) {
    const other = structuredClone(ctx);
    Object.assign(other.maintenance.foodRedemptions.pages[d.id], change);
    assert.equal(proof(d, other).level, 'partial');
  }
  review.recheck.lastMismatchAt = at(-1);
  assert.equal(proof(d, ctx).level, 'partial');
});

test('a public code alone never establishes a shopping discount, the documented source must match', () => {
  const d = { ...base, id: 'gs-12', title: '10 % Rabatt', url: 'https://www.gutscheine.at/shop' };
  const row = { id: d.id, source: d.url + '?code=12', observedCode: 'PUBLIC10', merchantDestinationObserved: 'https://example.test/', discountPercent: 10 };
  const rev = { dealId: d.id, sourceUrl: d.url, method: 'public_code', url: row.merchantDestinationObserved,
    publicCode: row.observedCode, expectedTitle: d.title, expectedDescription: d.description, verifiedAt: at(-2 * day),
    evidence: [{ url: row.source }] };
  const ctx = { manifest: { reviews: [rev] }, facts: facts(d, { kind: 'documented-voucher',
    sourceUrl: row.source, sourceHash: digest(row), terms: { discountPercent: 10 } }) };
  assert.equal(proof(d, ctx).level, 'partial');
  ctx.coupons = { records: [row] };
  assert.equal(proof(d, ctx).level, 'original');
  assert.ok(!JSON.stringify(proof(d, ctx)).includes(row.observedCode));
  row.discountPercent = 20;
  assert.equal(proof(d, ctx).level, 'partial');
});

test('jö press release and product cannot be interchanged across separate cards', () => {
  const d = { ...base, id: 'joe-omv-current-a', title: 'Gratis Latte mit jö', url: 'https://presse.ikp.at/offer?id=1',
    validUntil: '2027-01-31', promotionProducts: ['Latte'], promotionCampaignProducts: ['Latte', 'Cappuccino'] };
  const e = { source: 'official-merchant-press-release', sourceUrl: d.url, checkedAt: at(-3 * day),
    contentHash: sha('issuer page'), offerText: 'Jede Sorte einmal gratis bis 31. Jänner 2027', offerTiming: { validUntil: d.validUntil } };
  const ctx = { facts: facts(d, { kind: 'official-member-campaign', offerPageHash: e.contentHash,
    offerTextHash: sha(e.offerText), terms: { product: 'Latte', validUntil: d.validUntil } }) };
  assert.equal(proof({ ...d, evidence: e }, ctx).level, 'original');
  assert.equal(proof({ ...d, evidence: e, promotionProducts: ['Cappuccino'] }, ctx).level, 'partial');
  assert.equal(proof({ ...d, evidence: { ...e, offerText: 'Alles gratis' } }, ctx).level, 'partial');
});

test('a venue receipt only establishes identity or address', () => {
  const d = { ...base, approvedAt: undefined, id: 'venue', url: 'https://example.test/' };
  const ctx = { facts: facts(d, { kind: 'official-venue', terms: { addressOnly: true } }) };
  assert.equal(proof(d, ctx).level, 'partial');
  assert.deepEqual(proof(d, ctx).fields, ['venue', 'address']);
});

test('community needs matching independently observed public terms, never submission text alone', () => {
  const d = { ...base, id: 'community:example', originSource: 'community-submission', url: 'https://example.test/offer',
    pipelineLifecycle: { manualDecision: 'approved' }, submittedContent: 'PRIVATE_INPUT' };
  const time = at(-10000), reviewDay = time.slice(0, 10);
  const sources = [d.url, 'https://example.test/signup'].map(url => ({
    url, finalUrl: url, status: 200, fetchedAt: time, httpDate: new Date(time).toUTCString(), sha256: sha('terms-' + url),
  }));
  const verifiedFacts = { product: 'admission', offer: 'two for one' };
  const ctx = { publicReviews: { [reviewDay]: { date: reviewDay, sources, verifiedFacts } },
    facts: facts(d, { dealId: undefined, kind: 'independent-public-merchant-offer', receipt: 'independent-provider-review',
      reviewDay, verifiedAt: time, sourceCount: sources.length, sourceSetHash: digest(sources),
      sourceHash: sources[0].sha256, termsHash: digest(verifiedFacts) }) };
  assert.equal(proof(d, ctx).level, 'current');
  assert.equal(proof(d, ctx, undefined, new Date(+now + day)).level, 'original');
  assert.equal(proof(d, { facts: ctx.facts }).level, 'partial');
  assert.equal(proof({ ...d, title: 'Gratis!' }, ctx).level, 'partial');
  assert.equal(proof({ ...d, id: 'community:other' }, ctx).level, 'partial');
  assert.equal(proof({ ...d, pipelineLifecycle: {} }, ctx).level, 'partial');
  assert.equal(proof({ ...d, submittedContent: 'OTHER_PRIVATE_INPUT' }, ctx).level, 'current');
  assert.doesNotMatch(JSON.stringify([proof(d, ctx), ctx.facts]), /PRIVATE_INPUT|community:example/);
  const altered = structuredClone(ctx);
  altered.publicReviews[reviewDay].verifiedFacts.offer = 'expired';
  assert.equal(proof(d, altered).level, 'partial');
  sources[1].status = 403;
  assert.equal(proof(d, ctx).level, 'partial');
  assert.equal(proof(d, {}), null);
});

test('centre evidence requires two identical observations including branch, stock and combination limits', () => {
  const url = 'https://wienmitte-themall.at/angebot/beispiel/', validUntil = '2026-12-31';
  const d = {...base,id:'benefit-centre-detail-example',source:'Wien Mitte The Mall',originSource:'member-benefits-scraper',
    city:'Wien',address:'Landstraßer Hauptstraße 1B, 1030 Wien',title:'Bis zu 50 %',description:'Solange der Vorrat reicht. Nicht kombinierbar.',
    url,validUntil,expires:validUntil+'T23:59:59.999Z',expiryKind:'end',
    pipelineLifecycle:{stage:'published',manualDecision:'approved'},validity:{status:'ok',expiryDate:validUntil,finalUrl:url},
    evidence:{type:'official-centre-offer',sourceUrl:url,branchUrl:'',contentHash:sha('archived centre text'),checkedAt:at(-4*day)}};
  const item = {...d,approvedAt:undefined,pipelineLifecycle:undefined,evidence:{...d.evidence,checkedAt:at(-day)}};
  const check=(patch={},rows=[item],status='verified')=>proof({...d,...patch},{members:{source:d.originSource,deals:rows,
    centreReport:{checkedAt:at(-day),pages:[{url,status}],held:[]}}});
  assert.equal(check().level,'original');
  assert.equal(check({},[]).level,'partial');
  assert.equal(check({},[item,item]).level,'partial');
  assert.equal(check({},[item],'expired').level,'partial');
  for(const patch of [{description:'Immer kombinierbar'},{title:'50 %'},{address:'Anderes Center'},{conditions:'nur mit App'},
    {membershipRequired:'Club'},{validUntil:'2026-12-30'},{evidence:item.evidence}]) assert.equal(check(patch).level,'partial');
});
