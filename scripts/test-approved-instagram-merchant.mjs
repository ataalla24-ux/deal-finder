import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveApprovedInstagramMerchant } from '../scraper/approved-instagram-merchant.js';

const now = new Date('2026-12-16T18:00:00.000Z');
const seen = '2026-12-16T15:00:00.000Z';
const old = '2026-12-14T15:00:00.000Z';
const site = 'https://www.beispielgasthaus.at/';
const username = 'beispielgasthaus';
const caption = '2. Burger für 1 €! Gasthaus Beispiel, Beispieldorf 4, 1090 Wien';
const url = 'https://www.instagram.com/p/TESTcase_X1/';
const mediaId = '18000000000000000';
const published = '2026-12-16T10:13:51.000Z';
const profile = 'https://www.instagram.com/' + username + '/';

function fixture() {
  const deal = {
    id: 'meta-ig-' + mediaId, source: 'Instagram', originSource: 'Meta Instagram Hashtag API',
    brand: 'Instagram', title: '2. Burger für 1 €', description: 'Nur zum Mitnehmen.', url, caption,
    sourcePublishedAt: published, sourcePublishedAtSource: 'instagram-graph-timestamp', sourceAccountType: 'unknown',
    metaGraphCaption: caption, metaGraphMediaId: mediaId, metaGraphAccepted: true, metaGraphIsRepost: false,
    metaGraphVerified: true, metaGraphVerifiedAt: seen, slackTs: '1797127213.970369', slackThreadTs: '1797127213.456839',
    evidence: { sourceType: 'hashtag', sourceName: '#wien', mediaId },
    pipelineLifecycle: { manualDecision: 'approved', manualDecisionUser: 'U1' },
  };
  const message = { ts: deal.slackTs, thread_ts: deal.slackThreadTs, user: 'BOT',
    text: '<' + url + '|Zum Angebot>', reactions: [{ name: 'white_check_mark', users: ['U1'] }] };
  const post = { postKey: 'instagram:TESTcase_X1', mediaId, url, ownerUsername: username, caption,
    mediaType: 'IMAGE', sourceAccountType: 'merchant', isRepost: false, graphAccepted: true, verifiedAt: seen,
    sourcePublishedAt: published, sourcePublishedAtSource: 'instagram-graph-timestamp',
    sourceTypes: ['hashtag', 'account'], sourceNames: ['#wien', '@' + username] };
  const raw = { id: mediaId, caption: caption.replace('! ', '!\n'), timestamp: '2026-12-16T10:13:51+0000',
    permalink: url, username, media_type: 'IMAGE' };
  const source = { updatedAt: seen, rows: [raw], report: { incomplete: false } };
  const account = { username, accountType: 'merchant', viennaVerified: true, blockedByModeration: false };
  const venue = { sourceUrl: 'https://www.openstreetmap.org/node/123', name: 'Gasthaus Beispiel',
    website: site, address: 'Beispieldorf 4 1090 Wien', postcode: '1090', observedAt: seen };
  const directory = { merchants: [venue] };
  const receipt = { status: 'ok', checkedAt: seen, lastSuccessfulAt: seen, coverageLinkEvidence: {
    pageUrl: site, basis: 'same-merchant-host-response', observedAt: seen, socialLinks: { instagram: [profile] },
  } };
  const moderation = { hiddenDeals: [], blockedIds: [], blockedUrls: [], blockedText: [], blockedProviders: [] };
  const data = {
    'docs/instagram-graph-post-evidence.json': { posts: [post] },
    'docs/meta-instagram-scan-state.json': { version: 1, updatedAt: seen, sources: { ['account:' + username]: source } },
    'docs/instagram-merchant-registry.json': { generatedAt: seen, accounts: [account] },
    'reviews/vienna-merchant-directory.json': directory, 'reviews/vienna-merchant-website-state.json': { [site]: receipt },
    'docs/deal-moderation.json': moderation,
  };
  const notices = [];
  const resolve = () => resolveApprovedInstagramMerchant(deal, { now, message, botUserId: 'BOT',
    read: file => data[file], warn: (...args) => notices.push(args) });
  return { deal, message, post, source, raw, receipt, venue, account, directory, moderation, data, notices, resolve };
}

test('only the merchant changes, with the original approval, first-party link and current account post', () => {
  const { deal, resolve, notices } = fixture();
  const before = structuredClone(deal);
  assert.deepEqual(resolve(), { ...before, brand: 'Gasthaus Beispiel' });
  assert.deepEqual(deal, before);
  assert.deepEqual(notices, []);
});

test('missing approval, edited copy, ambiguous merchants and mismatching post or account data fail closed', () => {
  for (const change of [
    x => x.message.reactions.splice(0), x => x.message.reactions.push({ name: 'x', users: ['U2'] }),
    x => x.message.reactions[0].users = ['BOT'], x => x.message.ts = '1797127213.999999',
    x => x.message.thread_ts = 'other', x => x.message.user = 'NOTBOT', x => x.message.text = 'other',
    x => x.deal.pipelineLifecycle.manualDecision = 'rejected', x => x.deal.pipelineLifecycle.manualDecisionUser = 'U2',
    x => x.deal.brand = 'Manuell', x => x.deal.slackEditedFields = ['brand'], x => x.deal.liveEditedAt = seen,
    x => x.deal.sourceAccountType = 'creator', x => x.deal.evidence.sourceName = '#andere',
    x => x.deal.evidence.entityResolution = { ownerRole: 'discovery' }, x => x.deal.metaGraphCaption += '!',
    x => x.deal.metaGraphVerifiedAt = now.toISOString(), x => x.deal.sourcePublishedAt = '2026-12-10T09:00:00.000Z',
    x => x.deal.metaGraphBlockingReason = 'offer-expired', x => x.deal.metaGraphIsRepost = true,
    x => x.post.isRepost = true, x => x.post.verifiedAt = old, x => x.post.graphAccepted = false,
    x => x.post.ownerUsername = '', x => x.post.sourceTypes = 'hashtag-account', x => x.post.sourceAccountType = 'creator',
    x => x.post.sourceTypes.pop(), x => x.post.sourceNames.push('@someoneelse'), x => x.post.url += '?a=b',
    x => x.post.mediaId += '0', x => x.post.sourcePublishedAt = seen, x => x.post.caption += '!',
    x => x.raw.is_repost = true, x => x.raw.permalink = url.toLowerCase(), x => x.raw.username = 'someoneelse',
    x => x.raw.id += '1', x => x.raw.caption = caption.replace('1 €', '2 €'), x => x.raw.timestamp = seen,
    x => x.source.updatedAt = old, x => x.source.report.incomplete = true, x => x.source.rows.push(x.raw),
    x => x.account.viennaVerified = false, x => x.account.accountType = 'creator', x => x.account.blockedByModeration = true,
    x => x.receipt.coverageLinkEvidence.socialLinks.instagram = [profile, 'https://www.instagram.com/other/'],
    x => x.receipt.coverageLinkEvidence.pageUrl = 'https://other.at/', x => x.venue.instagram = 'other',
    x => { x.venue.instagram = username; delete x.receipt.coverageLinkEvidence; },
    x => x.directory.merchants.push({ ...x.venue, sourceUrl: 'https://www.openstreetmap.org/node/124' }),
    x => x.venue.address = 'Beispieldorf 44 1090 Wien', x => x.venue.name = 'Anderes Lokal',
    x => x.moderation.blockedUrls.push({ url: profile }), x => delete x.data['docs/meta-instagram-scan-state.json'],
  ]) {
    const x = fixture();
    change(x);
    assert.equal(x.resolve(), x.deal, String(change));
    assert.deepEqual(x.notices, []);
  }
});

test('a verified merchant cannot inherit a photo bound to the old brand', () => {
  for (const key of ['pendingDealImage', 'approvedDealImage', 'generatedDealImage', 'photoUrl',
    'imageApprovalContextHash', 'photoSubjectHash', 'communityPhotoRefresh', 'communitySingleApproval']) {
    const x = fixture();
    x.deal[key] = 'existing';
    const before = structuredClone(x.deal);
    assert.equal(x.resolve(), x.deal);
    assert.deepEqual(x.deal, before);
    assert.equal(x.notices.length, 1);
    assert.equal(x.notices[0][0], '[instagram-merchant-photo-recheck]');
  }
});
