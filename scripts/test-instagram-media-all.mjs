import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { githubQuotaStore, encodeCreditLedger, decodeCreditLedger } from '../scraper/instagram-shared-quota.js';
import { AiCreditDeferred, createCreditBudget, loadAiCreditPolicy, prepareBudgetedRequest } from '../scraper/ai-credit-budget.js';
import { buildConfig, normalizeGraphMediaItem } from '../scraper/meta-instagram-deals.js';
import { enrichInstagramGraphMedia } from '../scraper/instagram-media-evidence.js';
import { instagramMediaCoverage } from '../scraper/instagram-media-worker.js';

const now = new Date('2026-12-17T19:00:00Z');
const config = buildConfig({OPENAI_API_KEY:'fake-offline',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
  META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1', META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',
  META_INSTAGRAM_MEDIA_VISION_ENABLED:'1', META_INSTAGRAM_MEDIA_OCR_CONCURRENCY:'2',
  META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'0', META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'0',
  META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_DAY:'0', META_INSTAGRAM_MEDIA_ADAPTIVE_OCR:'1'},now);
const posts = (count, caption='Pizza Wien') => Array.from({length:count}, (_,i)=>({
  item:{id:String(1000+i), username:'offline',caption,timestamp:'2026-12-17T18:00:00Z',
    media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+i,permalink:'https://www.instagram.com/p/Wien'+i+'/'},
  context:{sourceType:'account',sourceName:'@offline',account:{username:'offline',accountType:'merchant',category:'food'}},
}));
const sample = (ocrText='1+1 gratis Kaffee bei jeder Pizza in Wien') => ({
  ocrText, imageCount:1,assetCount:1,availableAssetCount:1,downloadAttempts:1,errors:[],warnings:[],
  visionImages:['data:image/jpeg;base64,QQ=='],
});
const run = (entries, options={}) => enrichInstagramGraphMedia(entries,config,now,{
  tools:{tesseract:true},prioritizeOffers:true,analyzeItem:async()=>sample(),
  openAiFetchImpl:async()=>{throw new Error('Unexpected request in offline fixture');},
  evidenceReason:()=> 'no-concrete-offer', ...options,
});
const noDeal = {isDeal:false,confidence:1,offerText:'',locationText:'',validityText:'',exclusion:'generic-content'};
const response = output => Response.json({output_text:JSON.stringify(output),
  usage:{input_tokens:7,output_tokens:2,total_tokens:9}});

const closedCaption='Unser Café in Wien macht ab Montag Betriebsferien.';
const closedPhoto='Unser Café macht Betriebsferien ab Montag';
const ordinaryReason=(entry,proof)=>normalizeGraphMediaItem({...entry.item,_mediaEvidence:proof},entry.context,config,now).rejection;

test('a complete matching announcement or table booking needs no model, an offer printed only on a photo still does',async()=>{
  const pairs=[
    [closedCaption,closedPhoto],
    ['Unser Lokal in Wien ist bis Freitag auf Urlaub.','Auf Urlaub bis Freitag im Lokal Wien'],
    ['Wir wünschen euch allen besinnliche Feiertage mit euren Familien.','Besinnliche Feiertage wünschen wir euch allen'],
    ['Wir wünschen euch allen ein frohes neues Jahr.','Frohes neues Jahr wünschen wir euch allen'],
    ['Wir brauchen Unterstützung im Service in Wien. Jetzt bewerben!','Service in Wien jetzt bewerben'],
    ['Werde Teil unseres Teams in Wien als Barista.','Werde Teil unseres Teams als Barista'],
    ['Wir stellen in unserer Küche ein. Verstärkung gesucht!','Verstärkung gesucht in unserer Küche'],
    ['Für unser Café könnt ihr telefonisch einen Tisch reservieren.','Tisch reservieren im Café telefonisch'],
    ['Book your table at our café in Vienna.','Book your table at our café'],
    [closedCaption,closedPhoto+' Vorher Kaffee aufs Haus!'],
  ];
  const rows=posts(pairs.length),calls=[];
  rows.forEach((row,i)=>{row.item.caption=pairs[i][0];});
  const r=await run(rows,{evidenceReason:ordinaryReason,
    analyzeItem:async item=>sample(pairs[+item.id-1000][1]),
    classifyOcr:async input=>{calls.push(input.ocrText);return noDeal;}});
  assert.equal(r.report.analyzed,pairs.length);
  assert.equal(r.report.localReview.closedBeforeOcr,0);
  assert.equal(r.report.localReview.closedAfterOcr,pairs.length-1);
  assert.deepEqual(r.report.localReview.byDecision,{notice:7,editorial:2});
  assert.deepEqual(calls,[pairs.at(-1)[1]]);
  assert.equal(r.report.totalModelCalls,1);
  assert.equal(r.report.audit.localReviewIds.length,pairs.length-1);
  assert.doesNotMatch(JSON.stringify(r.report.localReview),/Betriebsferien|Barista|offline/);
  for(const row of rows.slice(0,-1)) {
    const proof=r.cache[row.item.id];
    assert.ok(proof.localDecision && !proof.ai && !proof.aiPending);
  }
});

test('ambiguous and benefit cues in either source keep a matching notice eligible',async()=>{
  const hints=['gratis Kaffee','1+1','🎁','#Rabatt','Döner umsonst','Kaffee 3','Kaffee 3,-','Kaffee statt Latte',
    'G R A T I S','Gratls','kostenl0s','R A B A T T','Codewort Winter','Kaffee geht auf uns','halber Preis','50 Prozent',
    'Free coffee','indirim','مجانا','nur bis Montag','Link in Bio','Details im zweiten Bild','Upgrade'];
  const rows=posts(hints.length*2,closedCaption);
  const pictures=rows.map((entry,i)=>{
    if(i<hints.length) entry.item.caption+=' '+hints[i];
    return i<hints.length ? closedPhoto : closedPhoto+' '+hints[i-hints.length];
  });
  const r=await run(rows,{analyzeItem:async item=>sample(pictures[+item.id-1000]),classifyOcr:async()=>noDeal});
  assert.equal(r.report.localReview.closed,0);
  assert.equal(r.report.totalModelCalls,rows.length);
});

test('single-photo screening abstains on incomplete evidence, mismatched text, conflicting posts and nonstandard collector decisions',async()=>{
  const variants=[
    {warnings:['tesseract timeout']},{errors:['incomplete-original']},{partialOriginal:true},
    {truncatedText:true},{availableAssetCount:2},{ocrText:'Betriebsferien'},
    {ocrText:'Unser Café in Wien zeigt das heutige Tagesgericht'},
    {ocrText:''},
  ];
  const rows=posts(variants.length+5,closedCaption);
  rows.at(-5).item.media_type='VIDEO';
  rows.at(-4).item.media_type='CAROUSEL_ALBUM';
  rows.at(-3).item.children={incomplete:true};
  rows.at(-2).item.caption='Unser Café macht Betriebsferien';
  const duplicate=structuredClone(rows.at(-1));
  duplicate.item.caption+=' 1+1 Kaffee';
  const r=await run([...rows,duplicate],{classifyOcr:async()=>noDeal,
    analyzeItem:async item=>({...sample(closedPhoto),...variants[+item.id-1000]})});
  assert.equal(r.report.localReview.closed,0);
  assert.equal(r.report.duplicateEntries,1);
  const unsafe=await run(posts(1,closedCaption),{evidenceReason:()=> 'missing-vienna-evidence',
    analyzeItem:async()=>sample(closedPhoto),classifyOcr:async()=>noDeal});
  assert.equal(unsafe.report.localReview.closed,0);
  assert.equal(unsafe.report.totalModelCalls,1);
});

test('only current complete saved OCR may close locally and an unconfirmed submission always stays pending',async()=>{
  const seed=await run(posts(1,closedCaption),{evidenceReason:ordinaryReason,analyzeItem:async()=>sample(closedPhoto)});
  const proof={...seed.cache['1000'],aiPending:true};
  delete proof.localDecision;
  const replay=(changes={},opts={})=>run(posts(1,closedCaption),{localOnly:true,
    analyzeItem:assert.fail,openAiFetchImpl:assert.fail,evidenceReason:ordinaryReason,cache:{1000:{...proof,...changes}},...opts});
  const matched=await replay();
  assert.equal(matched.report.localReview.closedBeforeOcr,1);
  const original=posts(1,closedCaption);
  const summary=instagramMediaCoverage({previous:{mediaBacklog:original},activeBacklog:original,
    media:matched,report:{generatedAt:now.toISOString()},config});
  assert.deepEqual([summary.savedLocalExits,summary.reviewedExits,summary.unverifiedExits],[1,0,0]);
  assert.equal(matched.report.totalModelCalls+matched.report.downloadAttempts,0);
  for(const invalid of [{contextKey:'changed'},{contentKey:'changed'},{ocrAnalyzedAt:'2026-12-15T12:00:00Z'},
      {awaitingVerification:proof},{aiFailure:{needsReceipt:true}},{reviewGap:'missing-original'}]) {
    const result=await replay(invalid);
    assert.equal(result.report.localReview.closed,0);
    assert.equal(result.backlog.length,1);
  }
  const held=await replay({},{localOnly:false,checkpoint:{unconfirmed:()=>true}});
  assert.equal(held.report.localReview.closed,0);
  assert.equal(held.report.unconfirmedRequests,1);
  assert.equal(held.report.totalModelCalls+held.report.downloadAttempts,0);
  assert.equal(held.backlog.length,1);
  const paused=await replay({},{localOnly:false,mediaHoldUntil:new Date(+now+60000).toISOString(),
    checkpoint:{unconfirmed:()=>true}});
  assert.equal(paused.report.unconfirmedRequests,1);
  assert.equal(paused.report.totalModelCalls+paused.report.downloadAttempts,0);
  const deferred=posts(1,closedCaption);
  deferred[0].mediaRetry={attempts:1,until:new Date(+now+60000).toISOString()};
  const retry=await run(deferred,{checkpoint:{unconfirmed:()=>true},analyzeItem:assert.fail});
  assert.equal(retry.report.unconfirmedRequests,1);
});

test('all 1366 posts are read and retained after a single declined reservation, zero AI sent',async()=>{
  let reservations=0;
  const r=await run([], {backlog:posts(1366),openAiFetchImpl:async(url, init, options)=>{
    reservations++;
    const req=prepareBudgetedRequest(url,init,options);
    assert.deepEqual(JSON.parse(req.init.body).reasoning,{effort:'medium',mode:'standard'});
    throw new AiCreditDeferred('instagram-provider-limit-invalid');
  }});
  assert.equal(config.mediaProcessAll,true);
  assert.equal(r.report.modelHold,'instagram-provider-limit-invalid');
  assert.equal(r.report.localReview.priorScreened,1366);
  assert.equal(r.report.localReview.remaining.awaitingModel,1366);
  assert.equal(r.report.analyzed,1366);
  assert.equal(new Set(r.report.audit.analyzedIds).size,1366);
  assert.equal(r.report.downloadAttempts,1366);
  assert.equal(r.backlog.length,1366);
  assert.equal(reservations,1);
  assert.equal(r.report.totalModelCalls+r.report.visionCalls+r.report.audit.aiCallIds.length,0);
  assert.equal(r.report.aiCircuit,null);
});
test('drains beyond previous day, run, pacing and asset counters, no duplicate posts or concurrency burst',async()=>{
  let active=0,peak=0,ready=0,most=0,requests=0;
  const rows=posts(219);
  const r=await run([...rows,structuredClone(rows[0])],{
    analyzeItem:async()=>{most=Math.max(most,++ready);return sample();},
    openAiFetchImpl:async(url,init,options)=>{
      peak=Math.max(peak,++active);
      requests++;
      ready--;
      assert.equal(options.executionProfile,'instagram-evaluation');
      await Promise.resolve();
      active--;
      return response(noDeal);
    },
  });
  assert.equal(peak,1);
  assert.ok(most<=17);
  assert.equal(requests,219);
  assert.equal(r.report.totalModelCalls,219);
  assert.equal(r.report.aiCalls,219);
  assert.equal(r.report.visionCalls,219);
  assert.equal(r.report.inputTokens,7*219);
  assert.equal(r.report.duplicateEntries,1);
  assert.equal(r.report.audit.aiCallIds.length,219);
  assert.ok(r.cache['1000'].ai);
  assert.equal(r.backlog.length,0);
});
test('uncertain cases have one individual check without an extra paid screening, no raw data',async()=>{
  const sizes=[];
  const r=await run(posts(35,'Unser Team in Wien'),{
    analyzeItem:async()=>sample('Neue Saison mit köstlicher Pizza am Abend'),
    openAiFetchImpl:async(url,init,options)=>{
      const req=prepareBudgetedRequest(url,init,options);
      const body=JSON.parse(req.init.body);
      if (body.text.format.name==='social_media_deal_evidence') return response(noDeal);
      const {rows}=JSON.parse(body.input);
      sizes.push(rows.length);
      return response({decisions:rows.map(({key})=>({key,verdict:'unsure',reason:'uncertain',quote:''}))});
    }
  });
  assert.deepEqual(sizes,[]);
  assert.equal(r.report.textScreen.reviewed,0);
  assert.equal(r.report.audit.textScreenIds.length,0);
  assert.equal(r.report.totalModelCalls,35);
  assert.equal(r.report.totalTokens,35*9);
  assert.equal(r.report.aiCalls,35);
  assert.equal(r.report.aiAccepted,0);
  assert.doesNotMatch(JSON.stringify(r.report),/Saison|Pizza|offline/);
});
test('provider guard hold at individual admission leaves every original available for later verification',async()=>{
  const r=await run(posts(41,'Unser Team in Wien'),{
    analyzeItem:async()=>sample('Neue Saison mit köstlicher Pizza am Abend'),
    openAiFetchImpl:async()=>{throw new AiCreditDeferred('instagram-provider-limit-invalid');},
  });
  assert.equal(r.report.textScreen.calls,0);
  assert.equal(r.report.modelHold,'instagram-provider-limit-invalid');
  assert.equal(r.report.totalModelCalls,0);
  assert.equal(r.report.analyzed,41);
  assert.equal(r.backlog.length,41);
});
test('credit storage holds distinguish read, write and quota errors without leaking untrusted data or dispatching',async()=>{
  for (const [action,storage,expected] of [
    ['read',{operation:'read-state-blob',httpStatus:503},'credit-storage-read-state-blob-http-503'],
    ['write',{operation:'write-state',httpStatus:403,rateLimited:true},'credit-storage-write-state-rate-limit'],
    ['write',{operation:'sensitive',httpStatus:'sensitive'},'credit-storage-write'],
  ]) {
    let attempts=0, dispatched=0;
    function fail() { attempts++; throw Object.assign(new Error('sensitive'),{storage}); }
    const store={read:action==='read'?fail:async()=>({revision:'fixture',state:{version:1,pausedUntil:0,reservations:[]}}),
      compareAndSwap:fail};
    const budget=createCreditBudget({store,policy:loadAiCreditPolicy(),request:()=>{dispatched++;throw Error('unexpected');}});
    const r=await run(posts(3),{openAiFetchImpl:budget});
    assert.equal(r.report.modelHold,expected);
    assert.equal(attempts,1);
    assert.equal(dispatched,0);
    assert.equal(r.report.totalModelCalls,0);
    assert.equal(r.backlog.length,3);
    assert.doesNotMatch(JSON.stringify(r.report),/sensitive/);
  }
});
test('a transient credit GET uses an existing attempt, rereads fresh state and never repeats a provider call',async()=>{
  for (const mode of ['timeout','socket','body','http','settle','persistent','after-pause','missing','rate','reset',
      'retry-after','bad-json','bad-hash','conflict','aborted','write','blob-hold','blob-limit','blob-timeout']) {
    let reads=0, writes=0, calls=0, waits=0;
    let bytes=Buffer.from(encodeCreditLedger({version:1,pausedUntil:0,reservations:[]}));
    const revision=()=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    const network=()=>Object.assign(new TypeError('sensitive'),{cause:{code:'ECONNRESET'}});
    const store=githubQuotaStore({GITHUB_REPOSITORY:'owner/repo',GH_TOKEN:'offline'},async(url, init)=>{
      if (url.includes('/git/ref/')) return Response.json({});
      if (init.method==='PUT') {
        writes++;
        if (mode==='write') throw network();
        if (mode==='conflict') return Response.json({},{status:409});
        const body=JSON.parse(init.body);
        assert.equal(body.sha,revision());
        bytes=Buffer.from(body.content,'base64');
        return Response.json({});
      }
      if (url.includes('/git/blobs/')) {
        assert.equal(mode,'blob-timeout');
        throw new DOMException('sensitive','TimeoutError');
      }
      reads++;
      if (reads===(mode==='settle'?2:1)||mode==='persistent') {
        if (mode==='timeout') throw new DOMException('sensitive','TimeoutError');
        if (mode==='aborted') throw new DOMException('sensitive','AbortError');
        if (mode==='body') return {status:200,headers:new Headers(),json:async()=>{throw network();}};
        if (mode.startsWith('blob-')) return Response.json({type:'file',encoding:'none',content:'',sha:revision(),
          size:1048579},{headers:mode==='blob-timeout'?{}:mode==='blob-limit'?{'x-ratelimit-remaining':'0'}:{'retry-after':'120'}});
        if (mode==='rate') return Response.json({},{status:429});
        if (mode==='reset') return Response.json({},{status:502,headers:{'x-ratelimit-remaining':'0'}});
        if (mode==='retry-after') return Response.json({},{status:503,headers:{'retry-after':'90'}});
        if (mode==='bad-json') return new Response('sensitive');
        if (mode==='bad-hash') return Response.json({sha:'0'.repeat(40),content:bytes.toString('base64')});
        if (mode==='http') return Response.json({},{status:502});
        if (mode!=='write') throw network();
      }
      if (mode==='missing') return Response.json({},{status:404});
      if (mode==='after-pause') bytes=Buffer.from(encodeCreditLedger({version:1,pausedUntil:Date.now()+60000,reservations:[]}));
      return Response.json({sha:revision(),encoding:'base64',content:bytes.toString('base64')});
    },{branch:'automation/openai-free-credit-budget',file:'openai-free-credit-budget.json',sleep:async()=>{}});
    const budget=createCreditBudget({store,policy:loadAiCreditPolicy(),sleep:async ms=>{
      assert(ms>=2000 && ms<=3000); waits++;
    },request:async()=>{
      calls++;
      return Response.json({status:'completed',output_text:JSON.stringify(noDeal),
        usage:{input_tokens:7,output_tokens:2,total_tokens:9}});
    }});
    const r=await run(posts(1),{openAiFetchImpl:budget});
    const success=['timeout','socket','body','http','settle','blob-timeout'].includes(mode);
    const retry=success||['persistent','after-pause','missing','conflict'].includes(mode);
    assert.equal(waits,Number(retry),mode);
    assert.equal(reads,success?3:mode==='conflict'?8:retry?2:1,mode);
    assert.equal(calls,Number(success),mode);
    assert.equal(writes,success?2:mode==='write'?1:mode==='conflict'?7:0,mode);
    assert.equal(r.backlog.length,Number(!success),mode);
    if(success)assert.deepEqual(decodeCreditLedger(bytes.toString()).reservations.map(row=>row.status),['settled']);
    if(mode==='persistent')assert.equal(r.report.modelHold,'credit-storage-read-state-transport');
    if(mode==='bad-hash')assert.equal(r.report.modelHold,'credit-storage-read-state-invalid-data');
    if(mode==='bad-json')assert.equal(r.report.modelHold,'credit-storage-read-state-invalid-response');
    if(mode==='blob-hold'||mode==='blob-limit')assert.equal(r.report.modelHold,'credit-storage-read-state-rate-limit');
    assert.doesNotMatch(JSON.stringify(r.report),/sensitive/);
  }
});
test('media admission exposes only fixed diagnostics and still stops after one refusal',async()=>{
  for (const [reason,expected] of [['model-provider-pause','model-provider-pause'],
    ['shared-storage-unavailable','shared-storage-unavailable'],['sensitive','credit-admission-deferred']]) {
    const r=await run(posts(3),{openAiFetchImpl:async()=>{
      throw Object.assign(new AiCreditDeferred(reason),{storageCode:'read-state-blob-http-403 sensitive'});
    }});
    assert.equal(r.report.modelHold,expected);
    assert.equal(r.report.totalModelCalls,0);
    assert.equal(r.backlog.length,3);
    assert.doesNotMatch(JSON.stringify(r.report),/sensitive/);
  }
});
test('a later checkpoint failure preserves the original credit hold independently',async()=>{
  const checkpoint={unconfirmed:()=>false,beforeModel:()=>true,afterModel:()=>false,packet:()=>{}};
  const r=await run(posts(2),{checkpoint,openAiFetchImpl:async()=>{
    throw Object.assign(new AiCreditDeferred('shared-storage-unavailable'),{storageCode:'write-state-rate-limit'});
  }});
  assert.equal(r.report.modelHold,'checkpoint-publication-failed');
  assert.equal(r.report.admissionHold,'credit-storage-write-state-rate-limit');
  assert.equal(r.report.totalModelCalls,0);
  assert.equal(r.backlog.length,2);
});
test('provider Retry-After stops new model calls but not local work, with no repost',async()=>{
  let attempts=0;
  const r=await run(posts(52),{openAiFetchImpl:async()=>{
    attempts++;
    return Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'retry-after':'7400'}});
  }});
  assert.equal(attempts,1);
  assert.equal(r.report.aiCalls,1);
  assert.ok(Date.parse(r.report.aiCircuit.retryAt)>=+now+7400000);
  assert.equal(r.report.analyzed,52);
  assert.equal(r.backlog.length,52);
});
test('technical deadlines and media provider holds never manufacture completed reads',async()=>{
  const r=await run(posts(52),{deadline:Date.now()-1});
  assert.equal(r.report.analyzed,0);
  assert.equal(r.report.runtimeDeferred,52);
  assert.equal(r.backlog.length,52);
  const stopped=await run(posts(52),{analyzeItem:async()=>({mediaRetryAt:new Date(+now+86400000).toISOString(),
    errors:['media HTTP 429'],downloadAttempts:1})});
  assert.equal(stopped.report.downloadAttempts,2);
  assert.equal(stopped.report.providerDeferred,50);
  assert.equal(stopped.backlog.length,52);
  const partial=await run(posts(1),{analyzeItem:async()=>({runtimeDeferred:true,downloadAttempts:1})});
  assert.equal(partial.backlog.length,1);
  assert.equal(partial.report.analyzed,0);
  assert.ok(!partial.backlog[0].mediaLastAttemptAt);
});

test('isolated invalid metered responses are held for that item, repeated contract failures stop spending',async()=>{
  for (const [fail,n] of [[()=>response({decisions:[]}),2],[()=>Response.json({output_text:'{}'}),1]]) {
    const r=await run(posts(39,'Unser Team in Wien'),{
      analyzeItem:async()=>sample('Neue Saison mit köstlicher Pizza am Abend'),openAiFetchImpl:async()=>fail(),
    });
    assert.equal(r.report.aiCircuit.haltBatch,true);
    assert.equal(r.report.totalModelCalls,n);
    assert.equal(r.report.aiCalls,n);
    assert.equal(r.report.textScreen.calls,0);
    assert.equal(r.report.analyzed,39);
    assert.equal(r.backlog.length,39);
  }
});
test('provider and ambiguous delivery failures stop AI, preserve every unresolved item and redact errors',async()=>{
  for (const fail of [()=>{throw new Error('test secret');},()=>Response.json({untrusted:'test secret'}),
    ()=>Response.json({error:{message:'test secret'}},{status:400})]) {
    const r=await run(posts(39),{openAiFetchImpl:async()=>fail()});
    assert.equal(r.report.totalModelCalls,1);
    assert.equal(r.report.aiCircuit.haltBatch,true);
    assert.equal(r.report.analyzed,39);
    assert.equal(r.backlog.length,39);
    assert.doesNotMatch(JSON.stringify(r),/test secret/);
  }
});
test('long backoff starts at receipt including elapsed collection time',async()=>{
  const r=await run(posts(45),{clockStart:Date.now()-400000,
    openAiFetchImpl:async()=>Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'retry-after':'172800'}})});
  assert.equal(r.report.totalModelCalls,1);
  assert.ok(Date.parse(r.report.aiCircuit.retryAt)>=+now+173200000);
  assert.equal(r.backlog.length,45);
});

test('OCR progresses during model latency, results rejoin the same run in bounded request groups',async()=>{
  let reads=0, release, calls=0, active=0, peak=0;
  const reading=new Promise(resolve=>{release=resolve;});
  const r=await run(posts(76),{
    analyzeItem:async()=>{
      if(++reads===60) release();
      return sample();
    },
    openAiFetchImpl:async()=>{
      peak=Math.max(peak,++active);
      if(++calls===1) await reading;
      active--;
      return response(noDeal);
    },
  });
  assert.equal(peak,1);
  assert.equal(calls,76);
  assert.equal(reads,76);
  assert.ok(r.report.extraDuringAi>=44);
  assert.equal(r.backlog.length,0);
  assert.equal(new Set(r.report.audit.aiCallIds).size,76);
});
test('refreshed media are governed by remaining shared Graph capacity and stop when it runs out',async()=>{
  let refresh=0;
  const r=await run(posts(28),{
    canRefreshMedia:()=>refresh<9,
    refreshMediaItem:async entry=>{refresh++;return {id:entry.item.id,media_url:entry.item.media_url+'?new'};},
    analyzeItem:async item=>item.media_url.includes('?new')?sample():{errors:['media HTTP 403'],downloadAttempts:1},
    openAiFetchImpl:async()=>response(noDeal),
  });
  assert.equal(refresh,9);
  assert.equal(r.report.mediaRefreshRecovered,9);
  assert.equal(r.report.aiCalls,9);
  assert.equal(r.backlog.length,19);
});
