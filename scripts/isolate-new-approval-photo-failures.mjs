import fs from 'node:fs';
import path from 'node:path';
import {communityApprovalVersionMatches} from '../scraper/community-single-approval.js';
import {approvedDealPhotoURL,isolatedPhotoKey} from './deal-photo-contract.mjs';
import {validateOriginalDealPhotos} from './validate-original-deal-photos.mjs';

const blockReason = reason => reason === 'community-approved-card-changed'
  ? 'Inhalt hat sich seit der Slack-Freigabe geändert; neue Vorschau erforderlich'
  : `Bildfreigabe ausstehend: ${reason}`;

export function isolateNewPhotoFailures({previous, proposed, beforeQueue, queue, feedback, rejected, now=new Date()}) {
  const prior = new Set(previous.map(deal => deal.id));
  const pending = new Map(beforeQueue.map(deal => [deal.id, deal]));
  const proposedIds = new Set(proposed.map(deal => deal.id));
  const byId = new Map(queue.map(deal => [deal.id, deal]));
  const blocked = new Map();
  for (const {id, reason} of rejected) {
    // Never excuse a regression of a live record, or lose an untracked row.
    if (!id || prior.has(id) || !proposedIds.has(id) || !pending.has(id))
      throw Error(`Cannot isolate existing or untracked photo failure: ${id}:${reason}`);
    const deal = byId.get(id) || pending.get(id);
    const {approvedAt, ...original} = deal;
    const priorBlock = original.approvalBlock || {};
    const block = {...priorBlock,reasons:[blockReason(reason)],checkedAt:now.toISOString()};
    if (reason === 'locked-photo-binding-invalid') {
      // Only a failed new candidate is put back. Record a bounded retry for
      // identical input. A user edit, a changed source or image reopens it.
      block.photoFailureKey = isolatedPhotoKey(original,reason);
      block.retryAt = new Date(+now + 6*3600000).toISOString();
    } else if (priorBlock.photoFailureKey) {
      delete block.photoFailureKey;
      delete block.retryAt;
    }
    byId.set(id, {...original, approvalBlock: block});
    blocked.set(id, reason);
  }
  return {
    deals: proposed.filter(deal => !blocked.has(deal.id)),
    queue: [...byId.values()],
    feedback: feedback.map(event => blocked.has(event.dealId) && event.publicationStatus === 'published'
      ? {...event, publicationStatus:'validator-blocked',validationReasons:[blockReason(blocked.get(event.dealId))]} : event),
    blocked,
  };
}

export async function isolateApprovalPhotoFailures({previousFeed, root=process.cwd(), prepareFeed, queuePath, snapshotPath, previousEdits, readPreviousFile}={}) {
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
  const list = doc => Array.isArray(doc) ? doc : doc.deals;
  const feedPath = 'docs/deals.json', publicQueuePath = 'docs/deals-pending-all.json';
  const reviewPath = 'docs/deal-review-feedback.json';
  const previous = list(previousFeed), feed = read(feedPath);
  const projected = prepareFeed(list(feed));
  const proof = await validateOriginalDealPhotos(projected, {root, previousDeals:previous});
  const rejected = proof.results.filter(row => row.status === 'invalid');
  const snapshot = read(snapshotPath);
  const versions = new Map(list(snapshot).filter(row => row.communitySingleApproval).map(row => [row.id,row.communitySingleApproval.version]));
  const rejectedIds = new Set(rejected.map(row => row.id));
  const priorIds = new Set(previous.map(row => row.id));
  for (const deal of projected) {
    if (!priorIds.has(deal.id) && !rejectedIds.has(deal.id) && versions.has(deal.id)
      && !communityApprovalVersionMatches(deal, versions.get(deal.id))) {
      rejected.push({id:deal.id,reason:'community-approved-card-changed'});
    }
  }
  if (!rejected.length) return [];
  // Workflow logs are public. Report only fixed reason codes, never a row,
  // source URL or raw exception from the private queue.
  const reasonCodes = [...new Set(rejected.map(row => /^[a-z][a-z-]{2,79}$/.test(row.reason)
    ? row.reason : 'photo-verification-failed'))].sort();
  console.log(`Approval isolation codes: ${reasonCodes.join(', ')}`);
  const queue = read(queuePath), feedback = read(reviewPath);
  const result = isolateNewPhotoFailures({previous, proposed:list(feed), beforeQueue:list(snapshot),
    queue:list(queue), feedback:feedback.events, rejected});
  // Confirm the same final verifier passes for the remaining rows before writing.
  const remaining = await validateOriginalDealPhotos(prepareFeed(result.deals), {root,previousDeals:previous});
  if (remaining.errors) throw Error('Photo guard still fails after isolating new candidates');
  const doc = value => ({...queue,deals:value,totalDeals:value.length});
  const editPath = 'docs/live-deal-edits.json';
  const edits = read(editPath);
  const oldEdits = new Map(previousEdits.edits.map(edit => [edit.dealId,edit]));
  const paths = new Set();
  for (const id of result.blocked.keys()) {
    const row = list(feed).find(deal => deal.id === id);
    const edit = edits.edits.find(entry => entry.dealId === id);
    for (const url of [row?.photoUrl,row?.approvedDealImage?.photoUrl,edit?.photoUrl]) {
      if (!approvedDealPhotoURL(url,id)) continue;
      const name = path.basename(new URL(url).pathname);
      paths.add(`docs/assets/approved-deal-photos/${name}`);
      paths.add(`reviews/deal-photos/${name}.json`);
    }
  }
  for (const file of paths) {
    const original = readPreviousFile(file);
    if (original != null) fs.writeFileSync(file,original);
    else fs.rmSync(file,{force:true});
  }
  const cleanEdits = edits.edits.flatMap(edit => !result.blocked.has(edit.dealId) ? [edit]
    : oldEdits.has(edit.dealId) ? [oldEdits.get(edit.dealId)] : []);
  if (JSON.stringify(cleanEdits) !== JSON.stringify(edits.edits)) write(editPath,{...edits,edits:cleanEdits});
  write(feedPath,{...feed,deals:result.deals,totalDeals:result.deals.length});
  // Preserve private Community rows in their store; never copy them to the repo.
  const {privateCommunityRow} = await import('./community-public-boundary.mjs');
  write(queuePath,doc(result.queue));
  write(publicQueuePath,doc(result.queue.filter(row => !privateCommunityRow(row))));
  write(reviewPath,{...feedback,events:result.feedback});
  return [...result.blocked.keys()];
}
