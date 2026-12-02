import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { subscriptionLifecycleApple, subscriptionLifecycleGoogle, subscriptionLifecycleSummary,
  recordSubscriptionLifecycle } from '../src/subscription-lifecycle.js';

const now = Date.parse('2026-12-02T18:00Z'), day = 86400000;
const original = '1357902468', renewal = '2468013579';
const token = 'private-google-purchase-token', orderId = 'GPA.0000-1111-2222-33333';
const iosProduct = 'com.stefanataalla.freefinderwien.premium.yearly', playProduct = 'freefinder.pro.yearly';
const hash = value => createHash('sha256').update(value).digest('hex');
const store = () => {
  let records = new Map(), queue = Promise.resolve();
  return { values: () => JSON.stringify([...records]), get: async k => structuredClone(records.get(k)),
    transaction(operation) {
      const current = queue.then(async () => {
        const copy = structuredClone(records);
        const value = await operation({ get: async k => copy.get(k), put: async (k, v) => {
          if (this.failKey === k) throw Error('fixture storage unavailable');
          copy.set(k,v);
        } });
        records = copy;
        return value;
      });
      queue = current.catch(() => {});
      return current;
    } };
};
const raw = patch => ({ environment: 'Production', bundleId: 'com.stefanataalla.freefinderwien', productId: iosProduct,
  type: 'Auto-Renewable Subscription', inAppOwnershipType: 'PURCHASED', transactionId: original,
  originalTransactionId: original, transactionReason: 'PURCHASE', price: 0, currency: 'EUR', offerDiscountType: 'FREE_TRIAL',
  purchaseDate: now - 8*day, expiresDate: now - day, ...patch });
const apple = (patch, fields) => {
  const tx = raw(patch);
  return subscriptionLifecycleApple({ transactionId: tx.transactionId, rawTransaction: tx, notificationType: 'SUBSCRIBED', ...fields }, now);
};
const charge = { transactionId: renewal, transactionReason: 'RENEWAL', price: 29990,
  offerDiscountType: undefined, purchaseDate: now-day, expiresDate: now+364*day };
const record = (s, id, fact) => recordSubscriptionLifecycle(s, 'subscription-lifecycle:event:' + hash(id), fact, true, hash, now);
const play = (params = {}) => {
  const id = params.id || orderId, start = params.start ?? now-8*day, end = params.end ?? now-day;
  const item = { productId: playProduct, latestSuccessfulOrderId: id, expiryTime: new Date(end).toISOString(), autoRenewingPlan: { autoRenewEnabled: false } };
  const purchase = { startTime: new Date(now-8*day).toISOString(), lineItems: [item],
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE', ...params.purchase };
  const order = { orderId: id, purchaseToken: token, state: 'PROCESSED',
    total: { currencyCode:'EUR', units: params.amount ?? '0' }, lineItems: [{ productId: playProduct, subscriptionDetails: {
      offerPhaseDetails: params.amount ? { baseDetails:{} } : { freeTrialDetails:{} },
      servicePeriodStartTime:new Date(start).toISOString(), servicePeriodEndTime:new Date(end).toISOString() } }], ...params.order };
  return subscriptionLifecycleGoogle({purchaseToken:token,...params.proof}, {purchase,order}, now);
};

test('reversed deliveries and parallel duplicate notifications converge on one trial, one first payment and a separate refund', async () => {
  const s = store();
  await Promise.all([record(s,'charge',apple(charge)), record(s,'charge',apple(charge)), record(s,'same-receipt',apple(charge))]);
  let counts = (await subscriptionLifecycleSummary(s)).byPlatform.ios;
  assert.equal(counts.paidChainsWithoutFirstPaymentEvidence,1); assert.equal(counts.confirmedFirstPaidChains,0);
  await record(s,'trial',apple({}));
  await record(s,'disable',apple(charge,{notificationType:'DID_CHANGE_RENEWAL_STATUS',subtype:'AUTO_RENEW_DISABLED',renewalInfo:{autoRenewStatus:0}}));
  await record(s,'refund',apple({...charge,revocationDate:now-1000},{notificationType:'REFUND'}));
  await record(s,'expired',apple(charge,{notificationType:'EXPIRED'}));
  counts = (await subscriptionLifecycleSummary(s)).byPlatform.ios;
  assert.deepEqual(counts,{observedChains:1,initialTrials:1,initialPaidChains:0,trialConvertedChains:1,
    paidChainsWithoutFirstPaymentEvidence:0,paidTransactions:1,paidRenewalsAfterPaidPeriod:0,retainedPaidChains:0,renewalDisabledChains:1,expiredChains:0,refundedTransactions:1,confirmedFirstPaidChains:1});
  assert(!s.values().includes(original)); assert(!s.values().includes(renewal));
});

test('missing history and unsupported transaction characteristics never establish a trial conversion', async () => {
  const s = store();
  await record(s,'late',apple({...charge,purchaseDate:now-3600000}));
  await record(s,'trial',apple({}));
  let counts = (await subscriptionLifecycleSummary(s)).byPlatform.ios;
  assert.equal(counts.trialConvertedChains,0); assert.equal(counts.paidChainsWithoutFirstPaymentEvidence,1);
  assert.equal(apple({environment:'Sandbox'}),null); assert.equal(apple({productId:'another-app.pro'}),null);
  assert.equal(apple({inAppOwnershipType:'FAMILY_SHARED'}),null); assert.equal(apple({type:'Consumable'}),null);
  assert.equal(apple({price:0,offerDiscountType:'PAY_AS_YOU_GO'}).initialTrial,false);
  assert.equal(apple({currency:null}).initialTrial,false);
  assert.equal(apple({...charge,price:undefined}).paid,false);
  assert.equal(apple({}, {notificationType:'DID_CHANGE_RENEWAL_STATUS',subtype:'AUTO_RENEW_DISABLED',renewalInfo:{autoRenewStatus:1}}).renewalDisabled,false);
  const initialPaid = apple({originalTransactionId:'777777777',transactionId:'777777777',price:4990,offerDiscountType:undefined});
  await record(s,'new-paid',initialPaid);
  counts=(await subscriptionLifecycleSummary(s)).byPlatform.ios;
  assert.equal(counts.initialPaidChains,1);assert.equal(counts.confirmedFirstPaidChains,1);
});

test('Google uses the processed, token-bound order, separates canceled and expired, and requires positive refund proof',async()=>{
  const s=store(), initial=play(), paid=play({id:orderId+'..0',amount:'29',start:now-day,end:now+364*day});
  await record(s,'g-pay',paid); await record(s,'g-start',initial);
  await record(s,'g-cancel',play({purchase:{subscriptionState:'SUBSCRIPTION_STATE_CANCELED'}}));
  let counts=(await subscriptionLifecycleSummary(s)).byPlatform.android;
  assert.equal(counts.trialConvertedChains,1);assert.equal(counts.renewalDisabledChains,1);assert.equal(counts.expiredChains,0);
  await record(s,'g-expired',play({purchase:{subscriptionState:'SUBSCRIPTION_STATE_EXPIRED'}}));
  await record(s,'g-refund',play({id:orderId+'..0',amount:'29',start:now-day,end:now+364*day,order:{state:'REFUNDED'},
    proof:{voided:true,orderId:orderId+'..0',refundType:1}}));
  counts=(await subscriptionLifecycleSummary(s)).byPlatform.android;
  assert.equal(counts.paidTransactions,1);assert.equal(counts.refundedTransactions,1);assert.equal(counts.expiredChains,1);
  assert.equal(play({purchase:{testPurchase:{}}}),null);
  assert.throws(()=>play({order:{purchaseToken:'not-bound'}}));
  assert.throws(()=>play({proof:{voided:true,orderId,refundType:1}}));
  assert.equal(play({order:{state:'PENDING'}}),null);
  assert.equal(play({order:{total:null}}).paid,false);assert.equal(play({order:{total:null}}).initialTrial,false);
  assert.equal(play({purchase:{linkedPurchaseToken:'replacement'}}).initialTrial,false);
  assert(!s.values().includes(token));assert(!s.values().includes(orderId));
});

test('failed storage does not acknowledge the marker and the verified event can be safely retried', async()=>{
  const s=store(), fact=apple({});
  s.failKey='subscription-lifecycle:summary';
  await assert.rejects(record(s,'same',fact));assert.equal(s.values(),'[]');
  s.failKey=null;await record(s,'same',fact);await record(s,'same',fact);
  assert.equal((await subscriptionLifecycleSummary(s)).byPlatform.ios.initialTrials,1);
});

test('verified paid retention needs adjacent paid periods and counts once when the earlier payment arrives last', async()=>{
  const s=store();
  const recent = apple({...charge,purchaseDate:now-day,expiresDate:now+27*day});
  const first = apple({transactionId:original,transactionReason:'PURCHASE',price:4990,offerDiscountType:undefined,
    purchaseDate:now-31*day,expiresDate:now-day,productId:'com.stefanataalla.freefinderwien.premium.monthly'});
  await record(s,'newer',recent);
  assert.equal((await subscriptionLifecycleSummary(s)).byPlatform.ios.retainedPaidChains,0);
  await record(s,'initial',first);await record(s,'replayed',recent);
  const x = await subscriptionLifecycleSummary(s);
  assert.equal(x.byPlatform.ios.retainedPaidChains,1);assert.equal(x.byPlatform.ios.paidRenewalsAfterPaidPeriod,1);
  assert.equal(x.byProduct[iosProduct].paidRenewalsAfterPaidPeriod,1);
  assert.equal(x.byProduct['com.stefanataalla.freefinderwien.premium.monthly'].confirmedFirstPaidChains,1);
});
