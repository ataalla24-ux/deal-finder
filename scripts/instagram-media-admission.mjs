import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export function due({event,parent,parentStatus='success',scan,previous,state,now=Date.now()}) {
  if(state?.version!==4 || !Array.isArray(state.mediaBacklog)) throw Error('Invalid Instagram media queue');
  // A failed ordinary scan may not have written a new report. Only resume
  // saved work, using the same freshness check as timer recovery.
  if(event==='workflow_run' && parentStatus!=='success') {
    if(parentStatus!=='failure' || !/^\d+$/.test(parent||'')) return false;
    event='schedule';
  }
  if(event==='workflow_run' && (!/^\d+$/.test(parent||'') || scan?.runProvenance?.runId!==parent
    || scan.mediaReviewDelegated!==true || scan.backlogOnly || scan.discoveryWork?.publicationFailed)) return false;
  if(!['workflow_dispatch','workflow_run','schedule'].includes(event)) return false;
  if(event==='workflow_dispatch') return true;
  // A selected batch does not cover the remainder of an incoming scan.
  if(previous?.targetedReview===true) previous=previous.lastFullReview;
  // The fallback timer should not displace a just-finished regular worker.
  if(event==='schedule' && Date.parse(previous?.finishedAt)>now-60*60*1000) return false;
  if(event==='workflow_run' && Date.parse(previous?.generatedAt)>=Date.parse(scan.finishedAt)) return false;
  return state.mediaBacklog.length>0 || Number(scan?.discoveryWork?.open)>0;
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const load=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const ready=due({event:process.env.GITHUB_EVENT_NAME,parent:process.env.PARENT_ID,parentStatus:process.env.PARENT_STATUS,
    scan:load('docs/meta-instagram-report.json'),previous:load('source-state/instagram-media-report.json'),
    state:load('docs/meta-instagram-state.json')});
  fs.appendFileSync(process.env.GITHUB_OUTPUT,'ready='+ready+'\n');
}
