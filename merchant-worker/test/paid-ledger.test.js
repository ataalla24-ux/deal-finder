import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { workerBundleOptions } from './bundled-apple-claims.js';
import { fileURLToPath } from 'node:url';
import { generateKeyPair, exportPKCS8 } from 'jose';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';
import { activeCampaigns, importLegacyPaid, publicCampaign, purchaseIdentity, removeExpiredCampaigns, savePaidCampaign } from '../src/campaign-ledger.js';

const DAY = 86400000;
const path = 'https://worker.test/api/merchant/campaigns';
const draft = { packageId:'starter', restaurantName:'Pizzeria Uno', dealTitle:'1+1 Pizza', address:'Testgasse 10, Wien',
  description:'Nur vor Ort', contactEmail:'fixture@example.test', oldPrice:'10 EUR', dealPrice:'5 EUR', category:'restaurant',
  offerValidityText:'Mittwochs', ctaURL:'https://example.test/booking/?x='+'x'.repeat(250)+'&offer=2#booking' };
const fields = ['id','status','packageId','packageName','restaurantName','dealTitle','description','offerValidityText',
  'oldPrice','dealPrice','address','ctaURL','category','createdAt','startsAt','endsAt'].sort();
const android = token => ({ ...draft, platform:'android', purchaseToken:token, transactionId:'order-'+token });

test('production purchase flow uses a single SQLite transaction for receipt, public feed and outbox', async t => {
  const appleKey = await generateKeyPair('ES256',{extractable:true});
  const bundle = await build({ ...workerBundleOptions,entryPoints:[fileURLToPath(new URL('../src/index.js',import.meta.url))] });
  let appleEnv = 'Sandbox';
  const posts = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    compatibilityDate:'2026-03-09', compatibilityFlags:['nodejs_compat'],
    modules:[{ type:'ESModule',path:'runtime.js',contents:bundle.outputFiles[0].text }],
    durableObjects:{ MERCHANT_PROMOS:{className:'MerchantPromoLedger',useSQLite:true} },
    kvNamespaces:['MERCHANT_CAMPAIGNS'], log:new Log(LogLevel.NONE), cf:false,
    bindings:{ GOOGLE_PLAY_ACCESS_TOKEN:'fixture', STRIPE_SECRET_KEY:'fixture', APP_STORE_CONNECT_KEY_ID:'fixture',
      APP_STORE_CONNECT_ISSUER_ID:crypto.randomUUID(), APP_STORE_CONNECT_PRIVATE_KEY:await exportPKCS8(appleKey.privateKey),
      SLACK_WEBHOOK_URL:'https://outbox.test/mock' },
    outboundService:async request => {
      const {host,pathname}=new URL(request.url);
      const token=pathname.split('/').pop();
      if (host==='outbox.test') { posts.push(await request.json()); return new Response('ok'); }
      if (host==='androidpublisher.googleapis.com') return Response.json({ purchaseState:0, consumptionState:0,
        orderId:'order-'+token, purchaseTimeMillis:Date.now()-29*DAY });
      if (host==='api.stripe.com') return Response.json({ id:token, payment_intent:'pi_test', customer:'cus_test',
        metadata:{ merchant_package_id:'starter',source:'freefinder-web' },
        payment_status:'paid',status:'complete',currency:'eur',amount_total:2599 });
      if (host==='api.storekit.itunes.apple.com' || host==='api.storekit-sandbox.itunes.apple.com') {
        if (appleEnv==='Sandbox' && host==='api.storekit.itunes.apple.com') return Response.json({}, {status:404});
        const receipt={ environment:appleEnv, bundleId:'com.stefanataalla.freefinderwien',
          productId:'com.stefanataalla.freefinderwien.merchant.starter', transactionId:token, purchaseDate:Date.now() };
        return Response.json({ signedTransactionInfo:'fixture.'+Buffer.from(JSON.stringify(receipt)).toString('base64url')+'.fixture' });
      }
      throw Error('Unexpected request in offline fixture');
    },
  }));
  t.after(()=>mf.dispose());
  async function submit(body) {
    const response=await mf.dispatchFetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    return { status:response.status, ...await response.json() };
  }
  async function feed() {
    const response=await mf.dispatchFetch(path);
    assert.equal(response.status,200);
    return (await response.json()).campaigns;
  }
  const apple = {...draft,platform:'ios',transactionId:'10000001'};
  assert.equal((await submit(apple)).status,400);
  assert.deepEqual(await feed(),[]);
  assert.equal(posts.length,0);
  appleEnv='Production';
  assert.equal((await submit(apple)).status,201);
  const two=await Promise.all(['one','two'].map(key=>submit(android(key))));
  assert.deepEqual(two.map(r=>r.status),[201,201]);
  const ids=new Set((await feed()).map(c=>c.id));
  assert.equal(ids.size,3);
  assert(two.every(r=>ids.has(r.campaign.id)));
  const repeated=await Promise.all(Array.from({length:6},(_,i)=>submit({...android('parallel'),transactionId:'client-'+i})));
  assert.equal(new Set(repeated.map(r=>r.campaign.id)).size,1);
  assert.equal(repeated.filter(r=>r.status===201).length,1);
  assert.equal(repeated.filter(r=>r.status===200 && r.duplicate).length,5);
  const mismatch=await submit({...android('one'),dealTitle:'Anderes Angebot'});
  assert.equal(mismatch.status,409);
  assert.equal(mismatch.ok,false);
  assert.equal(mismatch.code,'campaign_draft_conflict');
  assert.equal(mismatch.campaign.id,two[0].campaign.id);
  assert.equal(mismatch.campaign.dealTitle,draft.dealTitle);
  const stripe={...draft,platform:'web',stripeSessionId:'cs_test',transactionId:'pi_test'};
  assert.equal((await submit(stripe)).status,201);
  assert.equal((await submit({...stripe,transactionId:'cs_test'})).duplicate,true);
  const all=await feed();
  assert.equal(all.length,5);
  assert.equal(posts.length,5);
  for(const ad of [...all,...repeated.map(row=>row.campaign),mismatch.campaign]){
    assert.deepEqual(Object.keys(ad).sort(),fields);
    assert.equal(ad.ctaURL,draft.ctaURL);
  }
  // Old rows must pass the same projection. An unrelated expansion of
  // internal metadata must not change what an unauthenticated GET returns.
  const kv=await mf.getKVNamespace('MERCHANT_CAMPAIGNS');
  const legacy={...all[0],id:crypto.randomUUID(),contactEmail:'private@example.test',futurePrivateField:'internal',
    transactionId:'old-transaction',googlePlayPurchaseToken:'legacy',appStoreEnvironment:'google_play'};
  await kv.put('campaign:'+legacy.id,JSON.stringify(legacy));
  await kv.put('campaign:index',JSON.stringify([legacy.id]));
  const migrated=(await feed()).find(c=>c.id===legacy.id);
  assert.deepEqual(Object.keys(migrated).sort(),fields);
  const existing=await submit(android('legacy'));
  assert.equal(existing.status,200);
  assert.equal(existing.campaign.id,legacy.id);
  assert.equal(posts.length,5);
  // Repeat the original pair of concurrency reproducers 25 times against
  // a real local SQLite-backed object, including duplicated client IDs.
  const postsBefore = posts.length;
  for(let i=0;i<25;i++){
    const [a,b]=await Promise.all(['left','right'].map(side=>submit(android(side+i))));
    assert.deepEqual([a.status,b.status],[201,201]);
    const current=(await feed()).map(c=>c.id);
    assert(current.includes(a.campaign.id) && current.includes(b.campaign.id));
    const same=await Promise.all([submit(android('dup'+i)),submit(android('dup'+i))]);
    assert.deepEqual(same.map(r=>r.status).sort(),[200,201]);
    assert.equal(same[0].campaign.id,same[1].campaign.id);
  }
  assert.equal(posts.length-postsBefore,75);
  for(const length of [260,261,1000,1001]){
    const prefix='https://example.test/?q=';
    const ctaURL=prefix+'a'.repeat(length-prefix.length-6)+'&end=1';
    const result=await submit({...android('length-'+length),ctaURL});
    assert.equal(result.status,length>1000?400:201);
    if(length<=1000) assert.equal(result.campaign.ctaURL,ctaURL);
  }
});

test('retry after expiration never extends a package or requeues the notification', async t => {
  const now=Date.now();
  const data=new Map();
  const storage={
    get:async k=>data.get(k),put:async(k,v)=>data.set(k,v),transaction:async f=>f(storage),
    list:async({prefix})=>new Map([...data].filter(([key])=>key.startsWith(prefix))),
  };
  t.mock.method(Date,'now',()=>now);
  for(const [packageId,days] of [['starter',1],['spotlight',3],['city',8]]){
    const receiptKey=await purchaseIdentity('android',{googlePlayPurchaseToken:packageId});
    const campaign={...draft,packageId,id:crypto.randomUUID(),status:'paid',startsAt:now,endsAt:now+days*DAY};
    const request={receiptKey,campaign,provider:'android'};
    const created=await savePaidCampaign(storage,request);
    assert.equal(created.duplicate,false);
    data.delete('slack:pending:'+campaign.id);
    for(const elapsed of [days+8,16,30]){
      Date.now.mock.mockImplementation(()=>now+elapsed*DAY);
      const result=await savePaidCampaign(storage,{...request,campaign:{...campaign,id:crypto.randomUUID(),endsAt:now+(elapsed+days)*DAY}});
      assert.equal(result.duplicate,true);
      assert.deepEqual(result.campaign,publicCampaign(campaign));
      assert.deepEqual(await activeCampaigns(storage),[]);
      assert.equal([...data.keys()].filter(k=>k.startsWith('slack:')).length,0);
    }
  }
});

test('expired KV references need one bulk migration and no further per-campaign reads', async () => {
  const data=new Map();
  const storage={get:async k=>data.get(k),put:async(k,v)=>data.set(k,v)};
  const keys=Array.from({length:50},(_,i)=>String(i));
  let singles=0,batches=0;
  const kv={get:async k=>{
    if (k==='campaign:index') return keys;
    if(Array.isArray(k)){batches++;return new Map(k.map(key=>[key,null]));}
    singles++;
  }};
  await importLegacyPaid(storage,kv);
  await importLegacyPaid(storage,kv);
  assert.equal(singles,0);
  assert.equal(batches,1);
});

test('incomplete KV reads retry, lost and displaced active rows are backfilled once', async ()=>{
  const data=new Map(), ids=Array.from({length:51},(_,i)=>'old-'+i);
  const storage={get:async k=>data.get(k),put:async(k,v)=>data.set(k,v),transaction:async fn=>fn(storage)};
  let calls=0, pages=0;
  const rows=new Map([...ids,'orphan'].map(id=>['campaign:'+id,{id,status:'paid',endsAt:Date.now()+DAY,
    transactionId:'tx-'+id,contactEmail:'private@example.test'}]));
  const kv={
    get:async k=>{
      if(k==='campaign:index') return ids;
      assert(Array.isArray(k) && k.length<=50);
      calls++;
      return new Map(k.slice(calls===1 ? 1 : 0).map(key=>[key,rows.get(key)]));
    },
    list:async({cursor,limit})=>{
      pages++;
      const keys=[...rows.keys()].slice(cursor?50:0,cursor?undefined:limit);
      return {keys:keys.map(name=>({name})),list_complete:!!cursor,cursor:'page-two'};
    }
  };
  assert.equal(await importLegacyPaid(storage,kv),false);
  assert(!data.has('migration:paid:index'));
  assert.equal(await importLegacyPaid(storage,kv),false);
  assert.equal(await importLegacyPaid(storage,kv),true);
  assert.equal(await importLegacyPaid(storage,kv),true);
  assert.equal(calls,3);
  assert.equal(pages,2);
  const active=[...data].filter(([key])=>key.startsWith('active:')).map(([,row])=>row);
  assert.equal(new Set(active.map(r=>r.id)).size,52);
  assert(active.some(r=>r.id==='orphan'));
  assert(active.every(r=>!('contactEmail' in r)));
  assert(![...data.keys()].some(k=>k.startsWith('slack:')));
});

test('storage fault after receipt insertion rolls back the full SQLite booking and permits exactly one retry', async t=>{
  const bundle=await build({bundle:true,format:'esm',platform:'browser',write:false,stdin:{
    resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),
    contents:`
      import {savePaidCampaign} from './campaign-ledger.js';
      export class TestLedger {
        constructor(ctx){ this.storage=ctx.storage; }
        async fetch(request) {
          const storage=this.storage;
          if (request.method==='GET') return Response.json([...(await storage.list()).keys()]);
          const input=await request.json();
          const faulty={transaction:fn=>storage.transaction(tx=>fn({
            get:key=>tx.get(key),
            async put(key,value){
              if(key.startsWith('active:')) throw Error('simulated index failure');
              await tx.put(key,value);
            }
          }))};
          try { return Response.json(await savePaidCampaign(input.fail?faulty:storage,input)); }
          catch { return new Response('aborted',{status:503}); }
        }
      }
      export default {fetch(){return new Response('unused');}};
    `
  }});
  const mf=new Miniflare(convertV4MiniflareOptions({
    compatibilityDate:'2026-03-09',cf:false,log:new Log(LogLevel.NONE),
    modules:[{type:'ESModule',path:'runtime.js',contents:bundle.outputFiles[0].text}],
    durableObjects:{BOOKINGS:{className:'TestLedger',useSQLite:true}}
  }));
  t.after(()=>mf.dispose());
  const ns=await mf.getDurableObjectNamespace('BOOKINGS');
  const obj=ns.get(ns.idFromName('test'));
  const campaign={...draft,id:crypto.randomUUID(),status:'paid',endsAt:Date.now()+DAY};
  const receiptKey=await purchaseIdentity('android',{googlePlayPurchaseToken:'fixture'});
  const book=fail=>obj.fetch('https://ledger.test/',{method:'POST',body:JSON.stringify({campaign,receiptKey,provider:'android',fail})});
  const keys=()=>obj.fetch('https://ledger.test/').then(r=>r.json());
  assert.equal((await book(true)).status,503);
  assert.deepEqual(await keys(),[]);
  assert.equal((await (await book(false)).json()).duplicate,false);
  assert.equal((await (await book(false)).json()).duplicate,true);
  const saved=await keys();
  assert.equal(saved.length,4);
  assert(saved.some(k=>k.startsWith('paid:compact:')));
  assert(saved.includes(receiptKey) && saved.includes('slack:pending:'+campaign.id));
  assert(saved.some(k=>k.startsWith('active:')));
});

test('private receipt details compact without reopening any paid identity',async ()=>{
  const now=Date.now(), data=new Map();
  const storage={
    get:async k=>data.get(k),put:async(k,v)=>data.set(k,v),delete:async k=>data.delete(k),transaction:async f=>f(storage),
    list:async({prefix})=>new Map([...data].filter(([key])=>key.startsWith(prefix)).sort(([a],[b])=>a.localeCompare(b))),
  };
  const requests=[];
  for(const provider of ['ios','android','stripe']){
    const receiptKey=await purchaseIdentity(provider,{transactionId:'apple-fixture',googlePlayPurchaseToken:'play-fixture',stripeSessionId:'stripe-fixture'});
    const campaign={...draft,createdAt:now,id:crypto.randomUUID(),status:'paid',endsAt:now+DAY};
    const request={receiptKey,campaign,provider,purchasedAt:now-1000};
    requests.push(request);
    await savePaidCampaign(storage,request);
    assert.deepEqual(publicCampaign(data.get(receiptKey)),publicCampaign(campaign));
    assert.equal(data.get(receiptKey).purchasedAt,now-1000);
    data.delete('slack:pending:'+campaign.id);
  }
  await removeExpiredCampaigns(storage,now+36*DAY);
  assert.equal(data.get(requests[0].receiptKey).dealTitle,undefined);
  assert.equal(data.get(requests[2].receiptKey).dealTitle,draft.dealTitle);
  await removeExpiredCampaigns(storage,now+91*DAY);
  assert.equal(data.size,3);
  for(const request of requests){
    const guard=data.get(request.receiptKey);
    assert.equal(guard.address,undefined);
    assert.equal(guard.ctaURL,undefined);
    const result=await savePaidCampaign(storage,request);
    assert.equal(result.duplicate,true);
    assert.equal(result.campaign.id,request.campaign.id);
    assert.equal(result.campaign.provider,undefined);
    assert.equal(result.campaign.draftHash,undefined);
    const changed=await savePaidCampaign(storage,{...request,campaign:{...request.campaign,dealTitle:'Another ad'}});
    assert.equal(changed.code,'campaign_draft_conflict');
  }
  assert.equal(data.size,3);
});

test('promo history is read only during initial backfill and never copied to the public list', async ()=>{
  const now=Date.now(), data=new Map(), reads=[];
  for(let i=0;i<350;i++) data.set('code:'+i,{campaign:{id:'expired-'+i,endsAt:now-DAY}});
  const campaign={...draft,id:crypto.randomUUID(),status:'sponsored',startsAt:now-1000,endsAt:now+DAY};
  data.set('redemption:shared-id',{campaign:{...campaign,hiddenReason:'private',privateField:'fixture'}});
  data.set('code:hidden',{campaign:{...campaign,id:crypto.randomUUID(),hiddenAt:now}});
  const storage={
    get:async k=>data.get(k),put:async(k,v)=>data.set(k,v),transaction:async f=>f(storage),
    list:async({prefix,startAfter='',limit=10000})=>{
      reads.push(prefix);
      return new Map([...data].filter(([key])=>key.startsWith(prefix) && key>startAfter)
        .sort(([a],[b])=>a<b?-1:1).slice(0,limit));
    },
  };
  assert.deepEqual(await activeCampaigns(storage),[publicCampaign(campaign)]);
  assert.equal(reads.filter(r=>r==='code:').length,4);
  reads.length=0;
  assert.deepEqual(await activeCampaigns(storage),[publicCampaign(campaign)]);
  assert.deepEqual(reads,['active:']);
});
