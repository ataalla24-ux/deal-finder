import test from 'node:test';
import assert from 'node:assert/strict';
import {planFallbackThreads, exactFallbackCards} from '../scraper/slack-approve.js';

const now=new Date('2026-12-29T18:00:00Z');
const rows=Array.from({length:48},(_,i)=>({
  slackThreadTs:String(+now/1000-i*120-60)+'.001000',
  slackTs:String(+now/1000-i*120-30)+'.002000', id:'slot-'+i, url:'https://example.org/menu/'+i,
  pipelineLifecycle:{stage:'slack-sent'}, title:i===42?'1+1 Pizza gratis':'Mittagsmenü'
}));
const threads=rows.map(d=>d.slackThreadTs);
const plan=(queued=rows,limit=24,runNumber=1,retries=[])=>planFallbackThreads(
  [...threads,threads[0]],retries,queued,{limit,runNumber,now,ttlDays:14});

test('retry seats, thread limit, short and unlimited scans stay intact',()=>{
  assert.deepEqual(plan(rows,0).threads,threads);
  assert.deepEqual(plan(rows,64).threads,threads);
  for(const n of [1,2,4,8,24]) {
    const retries=threads.slice(-4);
    const {threads:chosen,rotated}=plan(rows,n,5,retries);
    assert.equal(new Set(chosen).size,n);
    assert.deepEqual(chosen.slice(0,4),retries.slice(0,n));
    assert(rotated.size <= Math.floor(n/8));
    if(n===24) assert.deepEqual(chosen.slice(4,20),threads.slice(0,16));
  }
  assert.deepEqual(plan([]).threads,threads.slice(0,24));
});

test('strong older thread is checked and other eligible threads rotate within the same cap',()=>{
  const seen=new Set();
  for(let turn=1;turn<=64;turn++) {
    const {threads:chosen,rotated}=plan(rows,24,turn);
    assert(rotated.has(threads[42]));
    assert.equal(chosen.length,24);
    assert.deepEqual(chosen.slice(0,18),threads.slice(0,18));
    for (const ts of chosen) seen.add(ts);
  }
  for(const ts of threads) assert(seen.has(ts));
});

test('rotated access excludes holds, private, stale, ambiguous, expired and decided cards',()=>{
  const last=rows.at(-1), only=[last];
  assert.equal(plan(only).rotated.size,1);
  for(const patch of [{slackTs:'1.0200'},{slackTs:'9999999999.0100'},{approvalBlock:{}},
    {pipelineLifecycle:{stage:'slack-sent',manualDecision:'rejected'}},{pipelineLifecycle:{stage:'published'}},
    {id:'community:123'},{submissionId:'private'},{originSource:'community-submission'},{validUntil:'2026-12-28'},{validOn:'2026-02-31'},{url:''}])
    assert.equal(plan([{...last,...patch}]).rotated.size,0,JSON.stringify(patch));
  for (const peer of [{...last,id:'other'},{...last,slackTs:'11.123456'}])
    assert.equal(plan([last,peer]).rotated.size,0);
});

test('only the exact queued bot card can move to a fresh reaction read',()=>{
  const row=rows[42];
  const msg={user:'BOT',ts:row.slackTs,thread_ts:row.slackThreadTs,reactions:[{name:'white_check_mark',users:['U']}],
    text:['1. 1+1 Pizza gratis','Marke/Restaurant: Pizzeria','Beschreibung: Gratis zweite Pizza in Wien',
      'Direktlink: <'+row.url+'|Original>','Deal-ID: '+row.id].join('\n')};
  const get=messages=>exactFallbackCards([row],messages,'BOT');
  assert.deepEqual(get([msg]),[row]);
  for (const patch of [{user:'UNKNOWN'},{text:'other'},{thread_ts:'1.23'},{reactions:[]},
    {ts:'0.0'},{text:msg.text.replace(row.url,'https://example.org/changed')},
    {text:msg.text.replace(row.id,'another')},{text:msg.text+'\nBildfreigabe: Genau dieses Foto erscheint in der App.'}])
    assert.deepEqual(get([{...msg,...patch}]),[]);
  assert.deepEqual(get(Object.assign([msg],{incomplete:true})),[]);
  assert.deepEqual(get([msg,msg]),[]);
  assert.deepEqual(get([msg,{text:'edit 1 titel: Eine Tasse Kaffee'}]),[]);
  assert.deepEqual(get([{...msg,ts:'old',text:msg.text.replace(row.id,'old')},msg]),[row]);
});

test('ordinary fallback rereads older reactions, retains an unreacted or superseded card and never writes to Slack',async()=>{
  const fs=await import('node:fs'), path=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {fileURLToPath,pathToFileURL}=await import('node:url');
  const root=fileURLToPath(new URL('../',import.meta.url));
  const folder=fs.mkdtempSync(path.join(tmpdir(),'approval-rotate-'));
  const original=globalThis.fetch, saved={...process.env};
  try {
    for(const dir of ['scraper','sentry','scripts']) fs.cpSync(path.join(root,dir),path.join(folder,dir),{recursive:true});
    fs.copyFileSync(path.join(root,'package.json'),path.join(folder,'package.json'));
    fs.symlinkSync(path.join(root,'node_modules'),path.join(folder,'node_modules'),'dir');
    for(const dir of ['docs','reviews']) fs.mkdirSync(path.join(folder,dir));
    for(const file of ['restaurant-coupon-documents.json','nordsee-coupon-cards-20261113.json'])
      fs.copyFileSync(path.join(root,'reviews',file),path.join(folder,'reviews',file));
    Object.assign(process.env,{SENTRY_DISABLED:'1',SLACK_BOT_TOKEN:'test-only',SLACK_CHANNEL_ID:'C_TEST',
      GITHUB_RUN_NUMBER:'2',APPROVE_FULL_SCAN_MAX_THREADS:'8',PENDING_QUEUE_TTL_DAYS:'14'});
    for (const key of ['APPROVE_SLACK_MESSAGE_TS','APPROVE_SLACK_REACTION','APPROVE_SLACK_REACTION_USER',
      'FREEFINDER_AUTOMATIC_DEAL_PHOTOS','COMMUNITY_QUEUE_PATH']) delete process.env[key];
    const pending=path.join(folder,'docs/deals-pending-all.json'),live=path.join(folder,'docs/deals.json');
    const base=Math.floor(Date.now()/1000)-120;
    const queue=rows.slice(0,9).map((row,i)=>({...row,brand:'Pizzeria',description:'Zweite Pizza gratis in Wien',
      slackThreadTs:String(base-60*i)+'.001000',slackTs:String(base-60*i+1)+'.002000'}));
    const row=queue.at(-1), reactions=[{name:'white_check_mark',users:['U_REVIEWER']}];
    const msg={user:'BOT',ts:row.slackTs,thread_ts:row.slackThreadTs,reactions,
      text:['1. Mittagsmenü','Marke/Restaurant: Pizzeria','Beschreibung: Zweite Pizza gratis in Wien',
        'Direktlink: <'+row.url+'|Original>','Deal-ID: '+row.id].join('\n')};
    const {main}=await import(pathToFileURL(path.join(folder,'scraper/slack-approve.js')));
    for (const fresh of [{...msg,reactions:[]},{...msg,ts:'12.001'}]) {
      let reads=0,threads=0;
      fs.writeFileSync(pending,JSON.stringify({deals:queue}));
      fs.writeFileSync(live,'{"deals":[]}');
      globalThis.fetch=async target=>{
        const url=new URL(target);
        assert.equal(url.hostname,'slack.com');
        if(url.pathname.endsWith('/auth.test'))return Response.json({ok:true,user_id:'BOT'});
        if(url.pathname.endsWith('/conversations.history'))return Response.json({ok:true,messages:[]});
        if(url.pathname.endsWith('/conversations.replies')){
          threads++;
          if (url.searchParams.get('ts')!==row.slackThreadTs) return Response.json({ok:false,error:'thread_not_found'});
          return Response.json({ok:true,messages:[msg]});
        }
        if(url.pathname.endsWith('/reactions.get')){
          if (url.searchParams.get('timestamp')===row.slackTs) reads++;
          return Response.json({ok:true,message:fresh});
        }
        throw Error('unexpected Slack write or external request');
      };
      await main();
      assert.equal(threads,8);
      assert.equal(reads,1);
      assert.equal(fs.readFileSync(live,'utf8'),'{"deals":[]}');
      const kept=JSON.parse(fs.readFileSync(pending)).deals;
      assert.equal(kept.length,9);
      assert(!kept.some(d=>d.pipelineLifecycle?.manualDecision));
    }
  } finally {
    globalThis.fetch=original;
    process.env=saved;
    fs.rmSync(folder,{recursive:true,force:true});
  }
});
