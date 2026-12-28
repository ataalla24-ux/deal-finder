import fs from 'node:fs';
import {isDeepStrictEqual as same} from 'node:util';
import {loadDiscoveryState} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash as h} from '../scraper/discovery-work-handoff.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {canonicalInstagramPostKey as key} from '../scraper/deal-evidence-utils.js';
const get=name=>JSON.parse(fs.readFileSync('docs/'+name+'.json')).deals;
const now=new Date();
globalThis.fetch=()=>{throw Error('offline')};
async function run(){
 const s=loadDiscoveryState('instagram-ai',{root:'.'}),arch=archivedCollectorRows('instagram-ai',s);
 const choices=[...get('deals'),...get('deals-pending-all')];
 const counts={};
 const flag=(k,n=1)=>counts[k]=(counts[k]||0)+n;
 const fields=new Set('title description url source category expires validUntil validOn price originalPrice discount conditions brand location distance address sourcePublishedAt evidence slackTs slackThreadTs id country latitude longitude validFrom originSource confidence pipelineLifecycle approvalBlock approvalCopyReview pendingDealImage lastCheckedAt lastUpdated updatedAt slug caption metaGraphCaption textSample ownerUsername checkedAt'.split(' '));
 for(const r of s.queue.filter(r=>!arch.has(r)&&!r.parked&&['already-live','already-queued-in-slack'].includes(r.reason))){
   const c=r.item,d=c.sourceDeal;flag('seen');
   const a=choices.filter(t=>d&&t.id===d.id&&t.slackTs===d.slackTs&&key(t.url)===r.key);
   if(!a.length){flag('noID');continue;}
   const b=a.find(t=>same(t,d))||a.find(t=>h(t)===h(d))||a[0];
   const p=same(b,d)?'exact':h(b)===h(d)?'hash':'different';
   const inc=v=>flag(p+'/'+v);
   inc('count');if(c.query)inc('query');if(c.preview)inc('preview');if(c.source==='all')inc('all');else if(c.source==='deals')inc('deals');else if(c.source.includes(','))inc('multiple');else inc('otherSource');
   if(a.length>1)inc('many');
   if(c.title===d.title)inc('title');
   if(c.snippet===[d.description,d.brand,d.distance,d.expires].filter(Boolean).join(' ').replace(/\s+/g,' ').trim())inc('snippet');
   if(c.url===d.url)inc('url');
   if(c.sourceAccount)inc('account');
   if(c.description)inc('descr');
   if(c.sourcePublishedAt===d.sourcePublishedAt)inc('posted');
   if(d.pipelineLifecycle?.manualDecision==='approved')inc('approved');
   if(d.pipelineLifecycle?.slackTs===d.slackTs)inc('bound');
   if(+now>=Number(d.slackTs)*1000 && Date.parse(r.firstSeenAt)>=Number(d.slackTs)*1000)inc('prior');
   for(const k of new Set([...Object.keys(b),...Object.keys(d)]))if(!same(b[k],d[k]))inc('diff-'+(fields.has(k)?k:'other'));
 }
 return counts;
}
try{console.log('AUDIT',JSON.stringify(await run()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
