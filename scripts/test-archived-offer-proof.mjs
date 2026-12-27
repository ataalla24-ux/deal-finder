import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { assessPublishedSources } from './live-offer-proof.mjs';
import { merchantBlockProof, listingProof } from './public-page-offer-proof.mjs';

const now = new Date('2026-12-14T12:00:00Z');
const at = '2026-12-14T11:00:00.000Z';
const sha = value => createHash('sha256').update(value).digest('hex');
test('archive replays a rotated merchant read only as original and respects changed/blocked material', () => {
  const name = 'beispiel.wien', mediaId = '17985483531004896', caption = 'Kaffee gratis bei Beispiel Wien';
  const url = 'https://www.instagram.com/p/DgfikGWMXMf/', approvedAt = '2026-12-08T20:55:14.000Z';
  const d = { id:'meta-ig-'+mediaId, brand:'Beispiel Wien',url,title:'Kaffee gratis',description:caption,approvedAt,
    pipelineLifecycle:{stage:'published',manualDecision:'approved',manualDecisionAt:approvedAt,publishedAt:'2026-12-08T20:56:00Z'},
    ownerUsername:name,sourceAccountType:'merchant',sourcePublishedAt:'2026-12-03T16:17:47.000Z',
    sourcePublishedAtSource:'url.instagramShortcode',metaGraphCaption:caption,metaGraphAccepted:true,
    metaGraphIsRepost:false,metaGraphVerified:true,metaGraphVerifiedAt:'2026-12-08T16:25:19.331Z',metaGraphMediaId:mediaId,
    evidence:{mediaId},validUntil:'2026-12-27' };
  d.approvedExpiryEvidence = captureApprovedExpiryEvidence(d,{now,sourceText:caption,verifiedAt:approvedAt});
  const post = { url,postKey:'instagram:DgfikGWMXMf',caption,mediaId,isRepost:false,ownerUsername:name,
    sourceAccountType:'merchant',sourceTypes:['account'],sourceNames:['@'+name],graphAccepted:true,
    sourcePublishedAt:'2026-12-03T16:18:05.000Z',sourcePublishedAtSource:'instagram-graph-timestamp',verifiedAt:at };
  const state = {};
  const run = (latest,patch={},store=state) => assessPublishedSources([{...d,...patch}],{now,root:'.',state:store,
    sourceRows:[{id:d.id,status:'review',issues:[]}],delivery:{assessments:[]},expiry:{assessments:[]},
    sourceEvidence:new Map([[d.id,latest]]),binding:()=>sha(d.id)}).rows[0];
  assert.equal(run().level,'partial');
  assert.equal(run(post).level,'current');
  assert.equal(run().reason,'instagram-archived-merchant-original');
  assert.equal(run().level,'original');
  assert.equal(run(undefined,{description:'Nur für Neukunden'}).level,'partial');
  assert.equal(run(undefined,{validUntil:'2026-12-29'}).level,'partial');
  assert.equal(run({...post,isRepost:true}).level,'partial');
  assert.equal(run().level,'partial');
  const confirmed = {...post,verifiedAt:'2026-12-14T11:10:00.000Z'};
  assert.equal(run(confirmed).level,'current');
  assert.equal(run({...post,isRepost:true,verifiedAt:'2026-12-14T11:20:00.000Z'}).level,'partial');
  assert.equal(run(confirmed).level,'partial');
  assert.equal(run().level,'partial');
  const corrupt = structuredClone(state);
  corrupt.offerArchives[0].terms.push('eur=0');
  assert.throws(()=>run(undefined,{},corrupt),/Damaged private offer archive/);
});
test('recurring terms require the complete unchanged block, a precise merchant and an independent successful read', () => {
  const url='https://pizza.example/', address='Linzer Straße 95 1140 Wien', brand='Pizzeria';
  const text='Zwei Pizzen abholen. Die günstigste Pizza ist gratis. Nur am Wochenende.';
  const d={ id:'pizza',url,brand,approvedAt:at,title:'Die günstigste Pizza ist gratis.',description:text,
    originSource:'vienna-merchant-website',expiryKind:'recurring',pipelineLifecycle:{stage:'published',manualDecision:'approved'},
    evidence:{source:'official-merchant-page',sourceUrl:url,locationEvidenceUrl:url,merchantSourceKey:'merchant-website:pizza.example',
      directoryLead:{website:url,name:brand,address},extractionMethod:'semantic-block',candidateLane:'merchant-website-review',
      textSample:text,contentHash:sha(text),checkedAt:at}};
  const row={dealID:d.id,status:'ok',httpStatus:200,invalid:false,blockedByProtection:false,transientError:false,
    sourceUrl:url,finalUrl:url,finalHost:'pizza.example',checkedAt:at,page:{title:brand+' | Wien',textSnippet:address+' '+text}};
  const check=(patch={},change={},rows=[{...row,...patch}])=>merchantBlockProof({...d,...change},
    {pages:{source:'github-live-deal-llm-review',inProgress:false,generatedAt:at,targetEvidence:rows}},now);
  assert.equal(check().level,'original');
  for(const patch of [{httpStatus:403},{blockedByProtection:true},{finalUrl:url+'other'},{checkedAt:'2027-01-01T10:00:00.000Z'},
    {page:{...row.page,textSnippet:text}},{page:{...row.page,textSnippet:address+' '+text+' Aktion beendet'}}]) assert.equal(check(patch),null);
  for(const change of [{description:text+' Auch bei Lieferung'},{price:2},{conditions:'Nur heute'},{brand:'andere'}]) assert.equal(check({},change),null);
  for (const extra of ['Nur mit Gutschein.', 'Nur für Mitglieder mit Mindestbestellwert 90 €.', 'Zuzahlung 5 €']) {
    assert.equal(check({page:{...row.page,textSnippet:address+' '+text+' '+extra}}),null);
    assert.equal(check({page:{...row.page,textSnippet:address+' '+extra+' '+text}}),null);
  }
  assert.equal(check({},{},[row,row]),null);
});
test('information is isolated from offers, with separate unresolved venue and opening checks',()=>{
  const d={id:'hillsong-vienna-kirche',url:'https://hillsong.com/austria/',brand:'Hillsong Vienna',type:'info',category:'kirche',
    title:'Hillsong Vienna',description:'Austria 📍 Palais Berg, Schwarzenbergplatz 3, 1010 Wien 📝 Kirche in deiner Nähe • Kirche zu bauen',
    address:'Palais Berg, Schwarzenbergplatz 3, 1010 Wien'};
  const proof={kind:'official-venue',reason:'venue-evidence-only',sourceUrl:d.url};
  const check=patch=>listingProof({...d,...patch},proof,{},now);
  assert.equal(check().level,'information');
  assert.equal(check().details.pageIdentityVerified,false);
  assert.equal(check().details.scheduleVerified,false);
  for(const patch of [{price:10},{validUntil:'2027-02-01'},{title:'Gratis Konzert'},{address:'Anders'}]) assert.equal(check(patch),null);
});
