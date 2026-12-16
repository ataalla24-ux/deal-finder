import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {distinctBlogSections,blogCandidates,validateBlogDraft,prepareServerBlog} from './server-blog-draft.mjs';

const now=new Date('2026-11-06T11:00:00Z');
const url='https://www.drei.at/de/dreiplus/ersparnisse/cleverfit/';
const deal={id:'example',title:'10 % fuer neue Mitglieder',brand:'clever fit',url,category:'freizeit'};
const text='Neue Mitglieder erhalten 10 Prozent Rabatt. Nur teilnehmende Studios. Code per SMS anfordern.';
const digest=value=>createHash('sha256').update(value).digest('hex');
const source={officialText:text,verifiedAt:now.toISOString(),contentHash:digest(text)};
const coverage={entries:[{id:deal.id,status:'covered',slug:'clever-fit-wien'}]};

test('blog accepts same-day verified existing guide, rejects stale, held and short-lived offers',()=>{
  assert.equal(blogCandidates([deal],coverage,new Map([[deal.id,source]]),now).length,1);
  assert.equal(blogCandidates([{...deal,validUntil:'2026-11-08'}],coverage,new Map([[deal.id,source]]),now).length,0);
  assert.equal(blogCandidates([deal],{entries:[{...coverage.entries[0],status:'held'}]},new Map([[deal.id,source]]),now).length,0);
  assert.equal(blogCandidates([deal],coverage,new Map([[deal.id,{...source,verifiedAt:'2026-11-05T23:01:00Z'}]]),now).length,1);
  assert.equal(blogCandidates([deal],coverage,new Map([[deal.id,{...source,verifiedAt:'2026-11-05T20:00:00Z'}]]),now).length,0);
});

test('historical coverage and verified source cannot republish a withdrawn municipal club offer', () => {
  const clubUrl = 'https://vorteilsclub.wien.at/meine-vorteile/noodle-king';
  const candidate = { ...deal, id: 'club', brand: 'Noodle King', title: '20 % auf Nudelboxen' };
  const history = { entries: [...coverage.entries, { id: candidate.id, status: 'covered', slug: 'noodle-king-wien-20-prozent-vorteilsclub' }] };
  for (const [clubDeal, proof] of [
    [{ ...candidate, url: clubUrl }, source],
    [candidate, { ...source, sourceUrl: clubUrl }],
  ]) {
    assert.deepEqual(blogCandidates([clubDeal, deal], history, new Map([
      [candidate.id, proof], [deal.id, source],
    ]), now).map(row => row.id), [deal.id]);
  }
});

test('blog holds malformed source timestamps individually and keeps other verified candidates',()=>{
  const invalid = {...deal,id:'invalid'};
  const allCoverage = {entries:[{...coverage.entries[0],id:invalid.id},...coverage.entries]};
  const cases = [
    [undefined,'source-verification-time-missing'],
    [null,'source-verification-time-missing'],
    ['','source-verification-time-missing'],
    ['  ','source-verification-time-missing'],
    ['invalid-date','source-verification-time-invalid'],
    [0,'source-verification-time-invalid'],
    [true,'source-verification-time-invalid'],
    [{},'source-verification-time-invalid'],
    ['2026-11-06','source-verification-time-invalid'],
    ['2026-11-06T10:00:00','source-verification-time-invalid'],
    ['2026-02-30T10:00:00Z','source-verification-time-invalid'],
    ['2026-11-06T24:00:00Z','source-verification-time-invalid'],
    ['2026-11-06T11:00:00.001Z','source-verification-time-future'],
    ['2026-11-07T10:00:00Z','source-verification-time-future'],
    ['2026-11-05T22:59:59.999Z','source-verification-not-today'],
  ];
  for (const [verifiedAt,reason] of cases) {
    const heldSources=[];
    const badSource={...source,verifiedAt};
    const before=JSON.stringify(badSource);
    const candidates=blogCandidates([invalid,deal],allCoverage,new Map([[invalid.id,badSource],[deal.id,source]]),now,{heldSources});
    assert.deepEqual(candidates.map(row=>row.id),[deal.id],String(verifiedAt));
    assert.deepEqual(heldSources,[{id:invalid.id,slug:'clever-fit-wien',reason}]);
    assert.equal(JSON.stringify(badSource),before,'source timestamp must not be repaired or invented');
  }
});

test('blog respects Vienna midnight and DST boundaries without accepting future verification',()=>{
  for (const [current,verifiedAt] of [
    ['2026-11-06T11:00:00Z','2026-11-05T23:00:00Z'],
    ['2026-11-06T11:00:00Z','2026-11-06T12:00:00+01:00'],
    ['2026-07-14T05:00:00Z','2026-07-13T22:00:00Z'],
    ['2026-03-29T01:00:00Z','2026-03-28T23:00:00Z'],
    ['2026-10-25T02:00:00Z','2026-10-24T22:00:00Z'],
  ]) {
    const clock=new Date(current),heldSources=[];
    assert.equal(blogCandidates([deal],coverage,new Map([[deal.id,{...source,verifiedAt}]]),clock,{heldSources}).length,1);
    assert.deepEqual(heldSources,[]);
    const beforeMidnight=new Date(Date.parse(verifiedAt)-1).toISOString();
    if (Date.parse(verifiedAt)!==+clock) {
      assert.equal(blogCandidates([deal],coverage,new Map([[deal.id,{...source,verifiedAt:beforeMidnight}]]),clock).length,0);
    }
  }
});

test('blog preserves explicit source blocks even when a current timestamp is present',()=>{
  for (const blocked of [{blockingReason:'maintenance-current-source-unavailable'},{...source,blockingReason:'maintenance-current-source-unavailable'}]) {
    const heldSources=[];
    assert.deepEqual(blogCandidates([deal],coverage,new Map([[deal.id,blocked]]),now,{heldSources}),[]);
    assert.deepEqual(heldSources,[{id:deal.id,slug:'clever-fit-wien',reason:'source-evidence-blocked',sourceReason:'maintenance-current-source-unavailable'}]);
  }
});

test('server blog reports a real maintenance source block and continues eligible guide preparation offline',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ff-blog-source-block-'));
  try {
    fs.mkdirSync(path.join(root,'docs/blog'),{recursive:true});fs.mkdirSync(path.join(root,'reviews'));
    const blocked={...deal,id:'blocked',url:'https://www.preisjaeger.at/deals/test-373434',enrichmentPending:true,enrichmentFields:['description']};
    const files={
      'docs/deals.json':{deals:[blocked,deal]},
      'reviews/blog-coverage-2026-10-30.json':{entries:[{...coverage.entries[0],id:blocked.id},...coverage.entries]},
      'reviews/maintenance-source-evidence.json':{entries:{[url]:{url,brand:deal.brand,status:'verified',text,hash:digest(text),checkedAt:now.toISOString()}}},
    };
    for (const [file,value] of Object.entries(files)) fs.writeFileSync(path.join(root,file),JSON.stringify(value));
    const original='<link rel="canonical" href="https://freefinder.at/blog/clever-fit-wien.html"><script type="application/ld+json">{"@type":"Article"}</script><div class="article-meta"><span>Original date</span><span>Original reading time</span></div><article class="article-body">Existing verified guide<h2 id="quelle">Quelle</h2></article>';
    fs.writeFileSync(path.join(root,'docs/blog/clever-fit-wien.html'),original);
    const report=await prepareServerBlog({root,now,allowAi:false,request:async()=>assert.fail('offline preparation must not call a model')});
    assert.equal(report.status,'offline-or-key-unavailable');
    assert.deepEqual(report.eligible,[{id:deal.id,slug:'clever-fit-wien'}]);
    assert.deepEqual(report.heldSources,[{id:blocked.id,slug:'clever-fit-wien',reason:'source-evidence-blocked',sourceReason:'maintenance-current-source-unavailable'}]);
    assert.equal(report.modelCalls,0);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'reviews/server-blog-report.json'))).heldSources,report.heldSources);
    for (const [file,value] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(root,file),'utf8'),JSON.stringify(value));
    assert.equal(fs.readFileSync(path.join(root,'docs/blog/clever-fit-wien.html'),'utf8'),original);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'reviews/server-blog-state.json'))).attempts,[]);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('new additions cannot recycle sections or existing prose with changed punctuation',()=>{
  const text = 'Nur wer die Karte vor dem Einkauf am Schalter vorzeigt bekommt den Rabatt.';
  const first = { heading: 'Wer spart?', text };
  const last = { heading: 'Welche Filiale?', text: 'Der Gutschein gilt nur in Wien.' };
  assert.equal(distinctBlogSections([first,last], 'Bisheriger Beitrag'), true);
  assert.equal(distinctBlogSections([first,{...last,heading:'WER SPART!'}], ''), false);
  assert.equal(distinctBlogSections([first,{...last,text:text.toUpperCase()}], ''), false);
  assert.equal(distinctBlogSections([first], text.replace('Karte', 'Karte,')), false);
  assert.equal(distinctBlogSections([{...first,text:'Beispiel '.repeat(100)}], ''), false);
});

test('blog draft rejects thin text, markup and invented evidence quotes',()=>{
  const draft={useful:true,title:'Der Mitgliedervorteil im Detail',sections:Array.from({length:3},()=>({heading:'Bedingungen beachten',text:Array(100).fill('Beispiel').join(' '),quote:text}))};
  assert.equal(validateBlogDraft(draft,{source}),true);
  assert.equal(validateBlogDraft({...draft,sections:[draft.sections[0]]},{source}),false);
  for(const patch of [{quote:'Jeder bekommt alles gratis.'},{text:'<script>test</script>'}])assert.equal(validateBlogDraft({...draft,sections:draft.sections.map(row=>({...row,...patch}))},{source}),false);
});

test('server blog records at most one daily attempt, writes only review artifacts, preserves published guide',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ff-blog-'));
  const before=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='fixture-not-a-real-key';
  try{
    fs.mkdirSync(path.join(root,'docs/blog'),{recursive:true});fs.mkdirSync(path.join(root,'reviews'));
    const write=(file,value)=>fs.writeFileSync(path.join(root,file),JSON.stringify(value));
    write('docs/deals.json',{deals:[deal]});write('reviews/blog-coverage-2026-10-30.json',coverage);
    write('reviews/maintenance-source-evidence.json',{entries:{[url]:{url,brand:deal.brand,status:'verified',text,hash:digest(text),checkedAt:now.toISOString()}}});
    const original='<link rel="canonical" href="https://freefinder.at/blog/clever-fit-wien.html"><script type="application/ld+json">{"@type":"Article"}</script><div class="article-meta"><span>Original date</span><span>Original reading time</span></div><article class="article-body">Existing verified guide<h2 id="quelle">Quelle</h2></article>';fs.writeFileSync(path.join(root,'docs/blog/clever-fit-wien.html'),original);
    let calls=0;
    const request=async()=>{calls++;return{ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({useful:true,title:'Die Konditionen im Vergleich',sections:[1,2,3].map(i=>({heading:'Regel '+i,text:'Beispiel '.repeat(90),quote:text}))})}}]})};};
    const report=await prepareServerBlog({root,now,allowAi:true,request});
    assert.equal(report.status,'no-safe-substantive-draft');assert.equal(calls,1);
    const second=await prepareServerBlog({root,now,allowAi:true,request});assert.equal(second.status,'daily-attempt-already-recorded');assert.equal(calls,1);
    write('reviews/2026-11-06-daily-blog.json',{result:'exists'});
    assert.equal((await prepareServerBlog({root,now,allowAi:true,request})).status,'existing-editorial-result-needs-no-second-draft');
    assert.equal(fs.readFileSync(path.join(root,'docs/blog/clever-fit-wien.html'),'utf8'),original);
    assert.equal(report.automaticPublicationEnabled,false);

    // Same candidate and same article, with and without an actually due,
    // source-supported live correction. A missing date alone is not a backlog.
    fs.unlinkSync(path.join(root, 'reviews/2026-11-06-daily-blog.json'));
    write('reviews/automatic-maintenance-policy.json', {version:1, enabled:true, maxAiCandidatesPerRun:1});
    const pending = {id:'live-pizza', brand:'Testlokal', title:'Pizza für 5 Euro', url:'https://example.com/pizza',
      validUntil:'2026-11-30', description:'Weitere Informationen folgen.', enrichmentPending:true, enrichmentFields:['description']};
    const sourceCopy = 'Pizza kostet für Mitglieder fünf Euro. Coupon vor der Bestellung aktivieren.';
    const completeGuideDeal = {...deal, forceKeep:true, description:text, validUntil:'2026-11-30'};
    const scenarios = [
      [{...pending}, false],
      [{...pending, caption:sourceCopy, enrichmentNextReviewAt:'2026-11-08T11:00:00Z'}, false],
      [{...pending, caption:sourceCopy, forceKeep:true}, false],
      [{...pending, caption:sourceCopy, description:sourceCopy, validUntil:'', enrichmentPending:false, enrichmentFields:[]}, false],
      [{...pending, caption:sourceCopy}, true],
    ];
    for (const [other, expected] of scenarios) {
      write('reviews/server-blog-state.json', {version:1, attempts:[]});
      write('docs/deals.json',{deals:[completeGuideDeal,other]});
      const beforeFeed=fs.readFileSync(path.join(root,'docs/deals.json'),'utf8');
      let requests=0, prioritySeen;
      const priority=await prepareServerBlog({root,now,allowAi:true,request:async (url,init,options)=>{
        requests++;
        prioritySeen=options.preserveDealCorrectionCapacity;
        if (expected) throw Object.assign(Error('priority'),{budgetReason:'pending-deal-correction-priority'});
        return request(url,init);
      }});
      assert.equal(requests,1);
      assert.equal(prioritySeen,expected,JSON.stringify(other));
      assert.equal(priority.modelCalls,expected?0:1);
      assert.equal(priority.status,expected?'pending-deal-correction-priority':'no-safe-substantive-draft');
      assert.equal(fs.readFileSync(path.join(root,'docs/deals.json'),'utf8'),beforeFeed);
      assert.equal(fs.existsSync(path.join(root,'reviews/automatic-deal-maintenance-state.json')),false);
    }

  }finally{if(before===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=before;fs.rmSync(root,{recursive:true,force:true});}
});
