import test from 'node:test';
import assert from 'node:assert/strict';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {classifyInstagramWork,registerInstagramInputs} from '../scraper/instagram-ai-agent.js';

const now=new Date('2026-12-19T13:00:00Z');
const stamp='2026-12-19T11:00:00Z';
const fresh='Heute in Wien Gratis Kaffee für alle.';
function post(n,caption=fresh) {
  const url='https://www.instagram.com/p/StrongOffer'+n+'/';
  return {url,title:'Unrelated search title',snippet:'Never include this search snippet',
    preview:{status:200,finalUrl:url,description:caption,captionEvidence:'exact-original-caption',
      pubDate:stamp,pubDateSource:'instagram-rendered-time-datetime'}};
}
const verdict=index=>({index,accept:false,confidence:.95,brand:'',title:'',description:'',category:'',
  expires:'',type:'rabatt',reason:'No discount'});
function fixture(t,enabled=true) {
  const prior=process.env.META_INSTAGRAM_STRONG_OFFER;
  t.after(()=>{
    if(prior===undefined)delete process.env.META_INSTAGRAM_STRONG_OFFER;
    else process.env.META_INSTAGRAM_STRONG_OFFER=prior;
  });
  if(enabled)process.env.META_INSTAGRAM_STRONG_OFFER='enforce';
  else delete process.env.META_INSTAGRAM_STRONG_OFFER;
  const requests=[],reservations=[];
  const create=state=>collectorState('instagram-ai',state,{now,save:(payload,commit)=>{
    if(commit.force)reservations.push(payload.queue.filter(row=>row.model?.status==='submitted').map(row=>row.item.url));
  }});
  const run=async(work,items,ready=registerInstagramInputs(work,items))=>{
    const result=await classifyInstagramWork(items,work,ready,{enabled:true,apiKey:'offline',now,
      fetchImpl:async(_url,init)=>{
        const batch=JSON.parse(JSON.parse(init.body).messages[1].content).candidates;
        requests.push(batch);
        const deals=batch.map(({index})=>verdict(index));
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({deals})}}],
          usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}});
      }});
    assert.deepEqual(result.result.errors,[]);
    assert.deepEqual(result.result.deals,[]);
    work.checkpoint();
    return result;
  };
  return {create,run,requests,reservations};
}

test('only current strong Vienna originals enter the text request and its durable reservation',async t=>{
  const {create,run,requests,reservations}=fixture(t);
  const work=create(null);
  const strong=[post(1),post(2,'Heute in Wien 1+1 Pizza.'),post(3,'Wien heute 40% Rabatt auf Pizza.')];
  const weak=post(4,'Wien heute 10% Rabatt auf Pizza.');
  const opening=post(5,'Heute Neueröffnung in Wien.');
  const elsewhere=post(6,'Heute in Graz Gratis Kaffee für alle.');
  const old=post(7);
  old.preview.pubDate='2026-12-01T10:00:00Z';
  const {screened,requested}=await run(work,[weak,...strong,opening,elsewhere,old]);
  assert.deepEqual(requested,strong);
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].map(row=>row.evidence),strong.map(c=>c.preview.description));
  assert.deepEqual(reservations,[strong.map(c=>c.url),[]]);
  assert.deepEqual([weak,opening,elsewhere,old].map(c=>screened.get(c)),['defer','defer','reject','reject']);
  assert.equal(work.store.counts.closed,2);
  const resumed=create(work.store);
  assert.equal(resumed.pending().filter(row=>row.reason==='strong-offer-evidence-needed'&&!row.model).length,2);
  assert.equal(resumed.outgoing().length,0);
  await run(resumed,[post(5)]);
  assert.equal(requests.length,2,'a genuine changed caption can be evaluated');
});

test('generated, mismatched and unavailable evidence cannot trigger text calls',async t=>{
  const {create,run,requests,reservations}=fixture(t);
  const work=create(null);
  const generated={url:post(10).url,title:fresh,sourceDeal:{url:post(10).url,description:fresh,originSource:'Instagram AI Agent',
    pubDate:stamp,pubDateSource:'instagram-graph-timestamp'}};
  const redirect=post(11);redirect.preview.finalUrl=post(12).url;
  const login=post(13);login.preview.loginWall=true;
  const snippet=post(14,'Willkommen in Wien.');snippet.snippet=fresh;
  const missingDate=post(15);delete missingDate.preview.pubDate;
  const changed=post(16);changed.sourceDeal={url:post(17).url,postCaption:fresh,pubDate:stamp,pubDateSource:'instagram-graph-timestamp'};
  const items=[generated,redirect,login,snippet,missingDate,changed];
  const {screened}=await run(work,items);
  assert.equal(screened.size,items.length);
  assert.deepEqual(requests,[]);
  assert.deepEqual(reservations,[]);
  assert.equal(work.pending().length,items.length);
  assert.ok(work.pending().every(row=>!row.model));
});

test('an original Graph caption is admissible and paid receipts survive restarts',async t=>{
  const {create,run,requests}=fixture(t);
  const work=create(null);
  const url=post(20).url;
  const graph={url,sourceDeal:{url,sourcePublishedAt:stamp,sourcePublishedAtSource:'instagram-graph-timestamp',
    originSource:'Meta Instagram Graph Evidence',metaGraphVerified:true,description:fresh}};
  const uncertain=post(21,'Unser neues Menü in Wien.');
  const items=[graph,uncertain];
  const ready=registerInstagramInputs(work,items);
  const row=[...ready.values()][1];
  row.model={status:'uncertain',version:row.version,at:stamp};
  await run(work,items,ready);
  const resumed=create(work.store);
  const {screened,result}=await run(resumed,items);
  assert.equal(requests.length,1);
  assert.equal(screened.size,0);
  assert.equal(result.health.receiptPending,1);
  assert.equal(graph.modelReviewed,true);
  assert.equal(resumed.pending().find(r=>r.key===row.key).reason,'model-receipt-pending');
});

test('without explicit enforcement the existing model selection remains intact',async t=>{
  const {create,run,requests}=fixture(t,false);
  const {screened}=await run(create(null),[post(30,'Öffnungszeiten in Wien.')]);
  assert.equal(screened.size,0);
  assert.equal(requests.length,1);
});
