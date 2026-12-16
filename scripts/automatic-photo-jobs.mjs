import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {automaticPhotosEnabled,jobMatches,photoDraft,loadPhotoRows} from '../scraper/automatic-photo-approval.js';
import {generatedDealImageKey,prepareGeneratedDealImagePreview} from '../scraper/generated-deal-images.js';
import {filterModeratedDeals,loadDealModeration} from '../scraper/deal-moderation-utils.js';
import {privateCommunityRow} from './community-public-boundary.mjs';

// The approval writer exports only the digests of recently validated jobs.
// The generator has no Slack credential and cannot publish a deal or edit the queue.
export function planPhotos(deals,{live=[],rows={},now=new Date(),allowed=null}={}) {
  const planned=[], seen=new Set(live.map(d=>d.id));
  for (const d of deals) {
    if (!jobMatches(d,now) || seen.has(d.id) || allowed && !allowed.has(d.approvalBlock.automaticPhoto)) continue;
    const date=now.toLocaleDateString('sv-SE',{timeZone:'Europe/Vienna'});
    if ([d.validUntil,d.expires].some(v=>/^\d{4}-\d{2}-\d{2}/.test(v) && v.slice(0,10)<date)) continue;
    const draft=photoDraft(d), key=generatedDealImageKey(draft,{unlabelled:true}), row=rows[key];
    if (row && (!['new','brief-ready','generated'].includes(row.status)
      || Date.parse(row.nextAttemptAt)>+now)) continue;
    planned.push({fingerprint:d.approvalBlock.automaticPhoto,private:privateCommunityRow(d),draft,key});
    seen.add(d.id);
    if (planned.length===2) break;
  }
  return planned;
}

export async function makePhotos(plan,options={}) {
  const batch={used:0,paused:false}, counts={};
  for (const {draft} of plan.slice(0,2)) {
    if (batch.paused) break;
    const result=await prepareGeneratedDealImagePreview(draft,{...options,batch,unlabelled:true});
    const state=result.imagePreparationState || 'unknown';
    counts[state]=(counts[state]||0)+1;
  }
  return counts;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const planning=process.argv[2]==='--plan';
  if (!automaticPhotosEnabled() || (!planning && process.argv[2]!=='--produce')) throw Error('Missing photo mode');
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8')).deals;
  const privateQueue=planning || process.env.HAS_PRIVATE_PHOTO==='true';
  const queue=read(privateQueue?'.community-internal/queue.json':'docs/deals-pending-all.json');
  const hashes=process.env.APPROVED_PHOTO_JOBS || '';
  if (!planning && !/^[a-f0-9]{64}(,[a-f0-9]{64})?$/.test(hashes)) throw Error('Invalid photo batch');
  const allowed=planning?null:new Set(hashes.split(','));
  const prior=planning?new Set(read('.community-internal/approval-before.json').map(d=>d.approvalBlock?.automaticPhoto)):null;
  const selected=queue.filter(d=>(!planning || !prior.has(d.approvalBlock?.automaticPhoto))
    && (process.env.PRIVATE_READS_EXHAUSTED!=='true' || !privateCommunityRow(d)));
  const moderated=filterModeratedDeals(selected,loadDealModeration()).deals;
  const plan=planPhotos(moderated,{live:read('docs/deals.json'),rows:loadPhotoRows(path.resolve('.')),allowed});
  if (planning) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT,'photos='+plan.map(p=>p.fingerprint).join(',')+'\nprivate_photo='+plan.some(p=>p.private)+'\n');
    console.log('Illustrations due after verified Slack approval: '+plan.length);
  } else {
    const counts=await makePhotos(plan);
    console.log('Illustration preparation: '+JSON.stringify(counts));
    if (counts['model-access-unavailable'] || counts['storage-unavailable']) process.exitCode=1;
  }
}
