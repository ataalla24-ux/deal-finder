import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';

// Exercise the sibling worker with the same local workerd dependency as the merchant ledger.
const bundle = await build({entryPoints:[fileURLToPath(new URL('../../referrals-worker/src/index.js',import.meta.url))],
  bundle:true,format:'esm',platform:'browser',write:false,target:'es2022'});
const draft = { restaurantName:'Pizzeria Uno', dealTitle:'1+1 Pizza', address:'Testgasse 10, Wien',
  description:'Nur vor Ort', contactEmail:'fixture@example.test', oldPrice:'10 EUR', dealPrice:'5 EUR', category:'restaurant',
  offerValidityText:'Mittwochs', ctaURL:'https://example.test/booking/?x='.padEnd(984,'x')+'&offer=2#booking' };

function setup(t, bindings={}) {
  const submitted=[], stripe=[];
  let fail = false;
  const mf = new Miniflare(convertV4MiniflareOptions({
    compatibilityDate:'2026-03-09',
    modules:[{ type:'ESModule',path:'runtime.js',contents:`
      export * from './worker.js';
      export {default} from './worker.js';
      import {ReferralClaims} from './worker.js';
      export class TimedClaims extends ReferralClaims {
        now() { return Date.now() + (this.advance ? 16000 : 0); }
        async fetch(request) {
          if (new URL(request.url).pathname === '/advance') { this.advance=true; return new Response('ok'); }
          return super.fetch(request);
        }
      }` }, { type:'ESModule',path:'worker.js',contents:bundle.outputFiles[0].text }],
    durableObjects:{ REFERRAL_CLAIMS:{className:'TimedClaims',useSQLite:true},
      BUSINESS_CHECKOUT:{className:'BusinessCheckout',useSQLite:true} },
    kvNamespaces:['REFERRAL_KV'], log:new Log(LogLevel.NONE), cf:false,
    bindings:{STRIPE_WEBHOOK_SECRET:'fixture',STRIPE_PRICE_BUSINESS_STARTER:'fixture',STRIPE_SECRET_KEY:'fixture',...bindings},
    outboundService:async request => {
      const {host,pathname}=new URL(request.url);
      if (host==='api.stripe.com' && pathname==='/v1/checkout/sessions') {
        stripe.push(new URLSearchParams(await request.text()));
        return Response.json({url:'https://stripe.test/checkout',id:'cs_sample_'+stripe.length});
      }
      if (pathname==='/api/merchant/campaigns') {
        submitted.push(await request.json());
        if (fail) { fail=false; return Response.json({ok:false},{status:502}); }
        return Response.json({ok:true,campaign:{id:crypto.randomUUID()}});
      }
      throw Error('Unexpected request in offline fixture');
    },
  }));
  t.after(()=>mf.dispose());
  async function send(path, data, headers={}) {
    const r=await mf.dispatchFetch('https://worker.test/api/'+path,data?{
      method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)}:{});
    return {...await r.json(),http:r.status};
  }
  const checkout = (campaign=draft,plan='businessStarter') => send('checkout/session',{plan,campaign});
  const status = tx => send('checkout/status?session_id='+tx.sessionId).then(r=>r.campaign);
  function event(tx,id,type='async_payment_succeeded',payment_status='paid') {
    const data={id,type:'checkout.session.'+type,data:{object:{id:tx.sessionId,payment_status,
      metadata:{plan:tx.plan,campaign_id:tx.campaignId},payment_intent:'pi_test',status:'complete'}}};
    const ts=Math.floor(Date.now()/1000);
    const sig=createHmac('sha256','fixture').update(ts+'.'+JSON.stringify(data)).digest('hex');
    return send('checkout/webhook',data,{'stripe-signature':'t='+ts+',v1='+sig});
  }
  return {mf,send,checkout,event,status,submitted,stripe,failOnce(){fail=true;}};
}

test('verified checkout events cannot demote submitted orders or lose booking links', async t=>{
  const {checkout,status,event,submitted,stripe,mf} = setup(t);
  assert.equal(draft.ctaURL.length,1000);
  for (const [field, max] of Object.entries({ restaurantName:90,dealTitle:110,description:360,address:140,
    ctaURL:1000,offerValidityText:160,oldPrice:40,dealPrice:40 })) {
    const value=field==='ctaURL' ? draft.ctaURL+'x' : 'x'.repeat(max+1);
    assert.equal((await checkout({...draft,[field]:value})).http,400,field);
  }
  assert.equal((await checkout(null,'pro')).http,410);
  assert.equal((await checkout(null,'plus')).http,410);
  assert.equal(stripe.length,0);
  for (const delayed of [true,false]) {
    const tx=await checkout();
    assert.equal(tx.http,200);
    const intermediate=()=>event(tx,'evt_start','completed','unpaid');
    if (!delayed) {
      assert.equal((await intermediate()).http,200);
      assert.equal((await status(tx)).status,'awaiting_payment');
    }
    const successes=await Promise.all([event(tx,'evt_success'),event(tx,'evt_success'),event(tx,'evt_paid','completed')]);
    assert.deepEqual(successes.map(r=>r.http),[200,200,200]);
    assert.equal((await intermediate()).http,200);
    await event(tx,'evt_failure','async_payment_failed','unpaid');
    assert.equal((await event(tx,'evt_success')).duplicate,true);
    const state=await status(tx);
    assert.equal(state.status,'merchant_submitted');
    assert.ok(state.paidAt && state.merchantSubmittedAt);
    assert.equal(submitted.filter(r=>r.stripeSessionId===tx.sessionId).length,1);
    assert.equal(submitted.at(-1).ctaURL,draft.ctaURL);
    assert.equal(submitted.at(-1).offerValidityText,draft.offerValidityText);
  }
  const kv=await mf.getKVNamespace('REFERRAL_KV');
  await kv.put('checkout:session:cs_old','campaign-old');
  await kv.put('checkout:campaign:campaign-old',JSON.stringify({id:'campaign-old',stripeSessionId:'cs_old',
    plan:'businessStarter',merchantSubmittedAt:Date.now(),status:'awaiting_payment'}));
  assert.equal((await status({sessionId:'cs_old'})).status,'merchant_submitted');
});

test('failed merchant submission stays retryable after an unpaid event, explicit subscriptions stay configured', async t=>{
  const {checkout,status,event,submitted,stripe,failOnce} = setup(t,{STRIPE_PRICE_PRO:'price_configured'});
  assert.equal((await checkout(null,'pro')).http,200);
  assert.equal(stripe[0].get('line_items[0][price]'),'price_configured');
  const tx=await checkout();
  failOnce();
  assert.equal((await event(tx,'evt_1')).http,502);
  await event(tx,'evt_2','completed','unpaid');
  assert.equal((await status(tx)).status,'merchant_submit_failed');
  assert.equal((await event(tx,'evt_1')).http,200);
  assert.equal((await status(tx)).status,'merchant_submitted');
  assert.equal(submitted.length,2);
  assert.deepEqual(submitted[1],submitted[0]);
});

test('FF claims commit each unique app launch once, ignore pre-store clicks and migrate in-flight claims',async t=>{
  const {send,mf}=setup(t);
  const api=(path,data)=>send('referrals/'+path,data);
  const inviterDeviceId='fixture-owner';
  const ns=await mf.getDurableObjectNamespace('REFERRAL_CLAIMS');
  for (let i=0;i<25;i++) {
    const code='FF-TEST'+i;
    assert.equal((await api('register',{code,inviterDeviceId})).http,200);
    const claims=await Promise.all(['ios','android'].map(async platform=>{
      const visitorId='fixture-'+platform;
      const {claimToken}=await api('claim/start',{code,visitorId});
      const claim={code,visitorId,claimToken};
      assert.equal((await api('claim/complete',{...claim,installSource:'website-download'})).pending,true);
      return {...claim,installSource:platform+'-first-launch',appDeviceId:platform+'-device'};
    }));
    assert.equal((await api('status?code='+code)).installs,0);
    assert.equal((await api('claim/complete',claims[0])).http,429);
    assert.equal((await api('claim/complete',{...claims[1],appDeviceId:inviterDeviceId})).http,403);
    await ns.get(ns.idFromName('ff:'+code)).fetch('https://claims.internal/advance');
    const results=await Promise.all([...claims,...claims].map(body=>api('claim/complete',body)));
    assert.equal(results.filter(x=>x.completed).length,2);
    assert.equal(results.filter(x=>x.alreadyClaimed).length,2);
    const status=await api('status?code='+code);
    assert.equal(status.installsCount,2);
    assert.equal(status.eligibleForPro,true);
  }
  const kv=await mf.getKVNamespace('REFERRAL_KV');
  const code='FF-OLD1', visitorId='fixture-late', claimToken=crypto.randomUUID();
  await kv.put('referral:code:'+code,JSON.stringify({inviterDeviceId,installs:[
    {visitorId:'fixture-1',installSource:'ios-first-launch'},{visitorId:'fixture-2',installSource:'website-download'}]}));
  await kv.put('referral:claim:'+claimToken,JSON.stringify({code,visitorId,startedAt:Date.now()-20000,status:'pending'}));
  assert.equal((await api('status?code='+code)).installs,1);
  assert.equal((await api('status?code='+code)).eligibleForPro,true);
  await kv.put('referral:pending:'+code+':'+visitorId,claimToken);
  assert.equal((await api('claim/start',{code,visitorId})).claimToken,claimToken);
  const oldLaunch={code,visitorId,claimToken,installSource:'ios-first-launch',appDeviceId:'fixture-device-1'};
  assert.equal((await api('claim/complete',oldLaunch)).installs,2);
  const other={code,visitorId:'fixture-other'};
  const token=(await api('claim/start',other)).claimToken;
  await ns.get(ns.idFromName('ff:'+code)).fetch('https://claims.internal/advance');
  assert.equal((await api('claim/complete',{...oldLaunch,...other,claimToken:token})).installs,2);
});
