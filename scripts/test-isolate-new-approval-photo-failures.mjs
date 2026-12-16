import test from 'node:test';
import assert from 'node:assert/strict';
import {isolateNewPhotoFailures} from './isolate-new-approval-photo-failures.mjs';

const hitomi = {id:'meta-ig-18116992763200443',title:'Hitomi Naschmarkt',slackTs:'1796240791.123759',pendingDealImage:{sha256:'reviewed'}};
const live = {id:'live',title:'Pre-existing live'};
const stroeck = {id:'community:stroeck',title:'Kleiner Kaffee um 1 €'};
const rejected = [{id:hitomi.id,reason:'locked-photo-binding-invalid'}];
test('Hitomi failure keeps original pending card and allows unrelated candidate', () => {
  const unrelated = {dealId:'irrelevant',publicationStatus:'published'};
  const result = isolateNewPhotoFailures({previous:[live],proposed:[live,hitomi,stroeck],
    beforeQueue:[hitomi,stroeck],queue:[],feedback:[{dealId:hitomi.id,publicationStatus:'published'},unrelated], rejected});
  assert.deepEqual(result.deals,[live,stroeck]);
  assert.equal(result.queue[0].slackTs,hitomi.slackTs);
  assert.deepEqual(result.queue[0].pendingDealImage,hitomi.pendingDealImage);
  assert.equal(result.feedback[0].publicationStatus,'validator-blocked');
  assert.equal(result.feedback[1],unrelated);
});
test('existing and unknown failed images still block the transaction', () => {
  const inputs = {previous:[live],proposed:[live,hitomi],beforeQueue:[hitomi],queue:[],feedback:[]};
  for (const id of [live.id,'unknown']) assert.throws(() => isolateNewPhotoFailures({...inputs,
    rejected:[{id,reason:'locked-photo-binding-invalid'}]}),/Cannot isolate existing or untracked/);
});

test('transaction keeps baseline and private queue, removes bad asset and reverts only its generated edit', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const {createHash} = await import('node:crypto');
  const {isolateApprovalPhotoFailures} = await import('./isolate-new-approval-photo-failures.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'ff-approval-photo-isolation-'));
  const old = process.cwd();
  try {
    process.chdir(dir);
    await fs.mkdir('docs/assets/approved-deal-photos',{recursive:true});
    await fs.mkdir('reviews/deal-photos',{recursive:true});
    await fs.mkdir('.community-internal');
    const oldImage = createHash('sha256').update(hitomi.id).digest('hex').slice(0,16)+'-'+'a'.repeat(64)+'.jpg';
    const photoUrl = 'https://freefinder.at/assets/approved-deal-photos/'+oldImage;
    const invalid = {...hitomi,photoUrl:'',approvedDealImage:{photoUrl}};
    const privateOther = {id:'community:private',originSource:'community-submission',submittedContent:{description:'private draft'}};
    const save = async (file,value) => fs.writeFile(file,JSON.stringify(value));
    const read = async file => JSON.parse(await fs.readFile(file,'utf8'));
    const imagePath = 'docs/assets/approved-deal-photos/'+oldImage;
    await fs.writeFile(imagePath,'new draft bytes');
    await save('docs/deals.json',{deals:[live,invalid,stroeck]});
    await save('docs/live-deal-edits.json',{edits:[{dealId:hitomi.id,photoUrl},{dealId:'live',title:'Keep this edit'}]});
    await save('docs/deal-review-feedback.json',{events:[{dealId:hitomi.id,publicationStatus:'published'}]});
    await save('.community-internal/queue.json',{deals:[privateOther]});
    await save('.community-internal/approval-before.json',{deals:[hitomi,privateOther,stroeck]});
    const options = {root:dir,previousFeed:{deals:[live]},previousEdits:{edits:[{dealId:hitomi.id,title:'Previously reviewed'}]},
      prepareFeed: deals=>deals,readPreviousFile:()=>null,
      queuePath:'.community-internal/queue.json',snapshotPath:'.community-internal/approval-before.json'};
    assert.deepEqual(await isolateApprovalPhotoFailures(options),[hitomi.id]);
    assert.deepEqual((await read('docs/deals.json')).deals,[live,stroeck]);
    assert.deepEqual((await read('docs/deals-pending-all.json')).deals.map(row=>row.id),[hitomi.id]);
    assert.deepEqual((await read('.community-internal/queue.json')).deals[0],privateOther);
    assert.deepEqual((await read('docs/live-deal-edits.json')).edits,
      [{dealId:hitomi.id,title:'Previously reviewed'},{dealId:'live',title:'Keep this edit'}]);
    assert.equal((await read('docs/deal-review-feedback.json')).events[0].publicationStatus,'validator-blocked');
    await assert.rejects(fs.stat(imagePath),{code:'ENOENT'});
    assert.deepEqual(await isolateApprovalPhotoFailures(options),[]);
  } finally {process.chdir(old); await fs.rm(dir,{recursive:true,force:true});}
});

test('late rollback records a bounded retry for exactly this photo, offer, rule and Slack card', async () => {
  const {planApprovalRetries} = await import('../scraper/slack-approve.js');
  const now = new Date('2026-12-16T12:00Z');
  const row = {...hitomi,slackThreadTs:'1796240791.111111',url:'https://example.test/one',
    pipelineLifecycle:{manualDecision:'approved'},evidence:{contentHash:'a'.repeat(64)}};
  const rollback = (deal, reason) => isolateNewPhotoFailures({previous:[],proposed:[deal],beforeQueue:[deal],
    queue:[],feedback:[],rejected:[{id:row.id,reason}],now}).queue[0];
  const held = rollback(row,'locked-photo-binding-invalid');
  assert.equal(held.approvalBlock.checkedAt,now.toISOString());
  assert.equal(held.approvalBlock.retryAt,'2026-12-16T18:00:00.000Z');
  assert.match(held.approvalBlock.photoFailureKey,/^[a-f0-9]{64}$/);
  const retry=(deal,hours=1)=>planApprovalRetries([deal],{now:new Date(+now+hours*3600000)}).approvalRetries;
  assert.equal(retry(held).length,0);
  assert.equal(retry(held,6).length,1);
  for (const patch of [{slackTs:'1796240791.222222'},{title:'Changed offer'},{brand:'Other merchant'},
    {url:'https://example.test/two'},{pendingDealImage:{sha256:'replaced'}},{evidence:{contentHash:'b'.repeat(64)}},
    {approvalBlock:{...held.approvalBlock,retryAt:'2035-02-01T00:00Z'}}]) assert.equal(retry({...held,...patch}).length,1);
  assert.equal(rollback(held,'original-photo-review-stale').approvalBlock.photoFailureKey,undefined);
  assert.equal(rollback(held,'original-photo-review-stale').approvalBlock.retryAt,undefined);
  assert.equal(row.approvalBlock,undefined);
});
