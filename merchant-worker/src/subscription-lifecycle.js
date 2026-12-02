// Inputs are exclusively authenticated Store responses from the notification handlers.
// The ledger holds hashes and period facts, never account IDs, purchase tokens or signed payloads.
const subscriptionLifecycleProducts = {
  ios: new Set(['com.stefanataalla.freefinderwien.premium.monthly', 'com.stefanataalla.freefinderwien.premium.yearly']),
  android: new Set(['freefinder.pro.monthly', 'freefinder.pro.yearly']),
};
const subscriptionLifecycleOrder = /^(GPA\.\d{4}-\d{4}-\d{4}-\d{5})(?:\.\.(0|[1-9]\d{0,5}))?$/;
const subscriptionLifecycleCounters = ['observedChains', 'initialTrials', 'initialPaidChains', 'trialConvertedChains',
  'paidChainsWithoutFirstPaymentEvidence', 'paidTransactions', 'paidRenewalsAfterPaidPeriod', 'retainedPaidChains', 'renewalDisabledChains', 'expiredChains', 'refundedTransactions'];
const subscriptionLifecycleZero = () => Object.fromEntries(subscriptionLifecycleCounters.map(key => [key, 0]));
const subscriptionLifecycleProductZero = () => ({ initialTrials: 0, confirmedFirstPaidChains: 0, paidTransactions: 0,
  paidRenewalsAfterPaidPeriod: 0, refundedTransactions: 0 });
const subscriptionLifecyclePeriod = (start, end, now) => Number.isSafeInteger(start) && start > 0 && start <= now
  && Number.isSafeInteger(end) && end > start;
const subscriptionLifecycleCurrency = value => typeof value === 'string' && /^[A-Z]{3}$/.test(value);
export const subscriptionLifecyclePlayProduct = id => subscriptionLifecycleProducts.android.has(id);

export function subscriptionLifecycleApple(proof, now) {
  const raw = proof.rawTransaction;
  if (!raw || proof.test || raw.environment !== 'Production' || raw.bundleId !== 'com.stefanataalla.freefinderwien'
    || !subscriptionLifecycleProducts.ios.has(raw.productId) || raw.inAppOwnershipType !== 'PURCHASED'
    || raw.type !== 'Auto-Renewable Subscription' || !/^\d{5,30}$/.test(raw.originalTransactionId)
    || !/^\d{5,30}$/.test(raw.transactionId) || proof.transactionId !== raw.transactionId
    || !subscriptionLifecyclePeriod(raw.purchaseDate, raw.expiresDate, now)) return null;
  const price = subscriptionLifecycleCurrency(raw.currency) && Number.isSafeInteger(raw.price) && raw.price >= 0 ? raw.price : null;
  const original = raw.transactionId === raw.originalTransactionId && raw.transactionReason === 'PURCHASE';
  const renewal = raw.transactionReason === 'RENEWAL' && raw.transactionId !== raw.originalTransactionId;
  const paid = price > 0 && raw.offerDiscountType !== 'FREE_TRIAL' && (original || renewal || raw.transactionReason === 'PURCHASE');
  return { platform: 'ios', chain: raw.originalTransactionId, series: raw.originalTransactionId, receipt: raw.transactionId, product: raw.productId,
    start: raw.purchaseDate, end: raw.expiresDate, initialTrial: original && price === 0 && raw.offerDiscountType === 'FREE_TRIAL',
    initialPaid: original && paid, paid, paidRenewal: renewal && paid, conversionCandidate: renewal && paid,
    renewalDisabled: proof.notificationType === 'DID_CHANGE_RENEWAL_STATUS'
      && proof.subtype === 'AUTO_RENEW_DISABLED' && proof.renewalInfo?.autoRenewStatus === 0,
    expired: proof.notificationType === 'EXPIRED' && raw.expiresDate <= now,
    refunded: price > 0 && proof.notificationType === 'REFUND' && Number.isSafeInteger(raw.revocationDate)
      && raw.revocationDate >= raw.purchaseDate && raw.revocationDate <= now };
}

function subscriptionLifecycleMoney(money) {
  if (!money || !subscriptionLifecycleCurrency(money.currencyCode) || !/^\d{1,15}$/.test(String(money.units ?? '0'))
    || !Number.isInteger(money.nanos ?? 0) || (money.nanos ?? 0) < 0 || (money.nanos ?? 0) >= 1e9) return null;
  return Number(money.units || 0) > 0 || (money.nanos || 0) > 0 ? 'positive' : 'zero';
}

export function subscriptionLifecycleGoogle(proof, { purchase, order, priorProduct } = {}, now) {
  const item = purchase?.lineItems?.[0], line = order?.lineItems?.[0];
  const product = item?.productId || priorProduct;
  if (proof.test || purchase && (Object.hasOwn(purchase, 'testPurchase') || purchase.lineItems?.length !== 1)
    || !subscriptionLifecyclePlayProduct(product)) return null;
  if (!order) return null;
  const match = subscriptionLifecycleOrder.exec(order.orderId);
  const target = proof.voided ? proof.orderId : item?.latestSuccessfulOrderId || purchase?.latestOrderId;
  if (!match || order.orderId !== target || order.purchaseToken !== proof.purchaseToken
    || line?.productId !== product || order.lineItems?.length !== 1 || !line.subscriptionDetails) {
    throw Error('Store order evidence mismatch');
  }
  if (!['PROCESSED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.state)) {
    if (proof.voided) throw Error('Store refund pending');
    return null;
  }
  const details = line.subscriptionDetails;
  const start = Date.parse(details.servicePeriodStartTime), end = Date.parse(details.servicePeriodEndTime);
  if (!subscriptionLifecyclePeriod(start, end, now)) return null;
  const phase = details.offerPhaseDetails;
  const trialPhase = phase ? Object.keys(phase).length === 1 && !!phase.freeTrialDetails : details.offerPhase === 'FREE_TRIAL';
  const amount = subscriptionLifecycleMoney(order.total);
  const paid = amount === 'positive' && !trialPhase;
  const initial = match[2] === undefined && purchase && !purchase.linkedPurchaseToken
    && Math.abs(start - Date.parse(purchase.startTime)) <= 60000;
  const partialRefund = order.state === 'PARTIALLY_REFUNDED' && Array.isArray(order.orderHistory?.partialRefundEvents)
    && order.orderHistory.partialRefundEvents.some(row => row?.state === 'PROCESSED_SUCCESSFULLY'
      && subscriptionLifecycleMoney(row.refundDetails?.total) === 'positive'
      && row.refundDetails.total.currencyCode === order.total?.currencyCode);
  const refunded = order.state === 'REFUNDED' || partialRefund;
  if (proof.voided && (!refunded || proof.refundType === 1 && order.state !== 'REFUNDED')) throw Error('Store refund pending');
  return { platform: 'android', chain: proof.purchaseToken, series: match[1], receipt: order.orderId, product, start, end,
    initialTrial: Boolean(initial && amount === 'zero' && trialPhase), initialPaid: Boolean(initial && paid),
    paid, paidRenewal: paid && match[2] !== undefined && !purchase?.linkedPurchaseToken,
    conversionCandidate: paid && match[2] === '0' && !purchase?.linkedPurchaseToken,
    renewalDisabled: purchase?.subscriptionState === 'SUBSCRIPTION_STATE_CANCELED' && item?.autoRenewingPlan?.autoRenewEnabled === false,
    expired: purchase?.subscriptionState === 'SUBSCRIPTION_STATE_EXPIRED' && Date.parse(item?.expiryTime) <= now,
    refunded: refunded && (amount === 'positive' || partialRefund
      || subscriptionLifecycleMoney(order.orderHistory?.refundEvent?.refundDetails?.total) === 'positive') };
}

export async function subscriptionLifecycleSummary(storage) {
  const summary = await storage.get('subscription-lifecycle:summary');
  const byPlatform = Object.fromEntries(['ios','android'].map(platform => {
    const counts = summary?.[platform] || subscriptionLifecycleZero();
    return [platform, { ...counts, confirmedFirstPaidChains: counts.initialPaidChains + counts.trialConvertedChains }];
  }));
  const byProduct = Object.fromEntries([...subscriptionLifecycleProducts.ios, ...subscriptionLifecycleProducts.android]
    .map(product => [product, summary?.products?.[product] || subscriptionLifecycleProductZero()]));
  return { ok: true, since: summary?.since ?? null, lastObservedAt: summary?.lastObservedAt ?? null, byPlatform, byProduct,
    scope: 'Verified production monthly and annual Pro subscription chains observed since measurement began. Counts of renewal disabled and expiry are historical distinct chains. Paid and refunded transactions are separate historical counts. First payment requires an original paid period or a confirmed initial trial directly followed by a paid period. Retention requires a verified paid renewal adjacent to another paid period in the same store series. These observations are not an active subscriber census.' };
}

export async function recordSubscriptionLifecycle(storage, markerKey, fact, excludedCreator, hash, now) {
  const prefix = 'subscription-lifecycle:';
  const chainHash = fact && await hash(fact.platform + ':' + fact.chain);
  const seriesHash = fact?.platform === 'android' ? await hash('android:' + fact.series) : chainHash;
  const receiptKey = fact && prefix + 'receipt:' + await hash(fact.platform + ':' + fact.receipt);
  return storage.transaction(async tx => {
    const seen = await tx.get(markerKey);
    if (seen) return seen;
    const marker = { excludedCreator };
    if (fact) {
      const chainKey = prefix + 'chain:' + chainHash;
      const chain = await tx.get(chainKey) || {};
      const receipt = await tx.get(receiptKey) || {};
      if (receipt.chainHash && (receipt.chainHash !== chainHash || receipt.product !== fact.product)) {
        throw Error('Conflicting store receipt identity');
      }
      const summary = await tx.get(prefix + 'summary') || { since: now };
      const counts = summary[fact.platform] ||= subscriptionLifecycleZero();
      const products = summary.products ||= {};
      const product = products[fact.product] ||= subscriptionLifecycleProductZero();
      const priorFirstProduct = chain.initialPaidProduct || (chain.converted && chain.firstObservedPaid?.product);
      const hadUnknown = Boolean(chain.paid && !chain.initialPaid && !chain.converted);
      if (!chain.seen) { chain.seen = true; counts.observedChains++; }
      if (fact.initialTrial && !chain.trialEnd) {
        chain.trialEnd = fact.end; chain.trialSeries = seriesHash; counts.initialTrials++; product.initialTrials++;
      }
      if (fact.initialPaid && !chain.initialPaid) { chain.initialPaid = true; chain.initialPaidProduct = fact.product; counts.initialPaidChains++; }
      if (fact.paid && !receipt.paid) { receipt.paid = true; chain.paid = true; counts.paidTransactions++; product.paidTransactions++; }
      if (fact.refunded && !receipt.refunded) { receipt.refunded = true; counts.refundedTransactions++; product.refundedTransactions++; }
      if (fact.renewalDisabled && !chain.disabled) { chain.disabled = true; counts.renewalDisabledChains++; }
      if (fact.expired && !chain.expired) { chain.expired = true; counts.expiredChains++; }
      // Exact adjacent periods bind the first paid renewal to its trial in either arrival order.
      if (fact.paid && (!chain.firstObservedPaid || fact.start < chain.firstObservedPaid.start)) {
        chain.firstObservedPaid = { start: fact.start, seriesHash, renewal: fact.conversionCandidate, product: fact.product };
      }
      const first = chain.firstObservedPaid;
      const converted = Boolean(!chain.initialPaid && first?.renewal && chain.trialEnd === first.start && chain.trialSeries === first.seriesHash);
      counts.trialConvertedChains += Number(converted) - Number(Boolean(chain.converted));
      chain.converted = converted;
      const firstProduct = chain.initialPaidProduct || (converted && first.product);
      if (firstProduct !== priorFirstProduct) {
        if (priorFirstProduct) products[priorFirstProduct].confirmedFirstPaidChains--;
        if (firstProduct) products[firstProduct].confirmedFirstPaidChains++;
      }
      if (fact.paid) {
        // Only a paid period ending at the start of a paid renewal proves paid retention.
        const boundaries = [[fact.end, { ended: true }]];
        if (fact.paidRenewal) boundaries.push([fact.start, { renewalProduct: fact.product }]);
        for (const [at, update] of boundaries) {
          const key = prefix + 'boundary:' + seriesHash + ':' + chainHash + ':' + at;
          const boundary = { ...await tx.get(key), ...update };
          if (boundary.ended && boundary.renewalProduct && !boundary.counted) {
            boundary.counted = true;
            counts.paidRenewalsAfterPaidPeriod++;
            products[boundary.renewalProduct].paidRenewalsAfterPaidPeriod++;
            if (!chain.retained) { chain.retained = true; counts.retainedPaidChains++; }
          }
          await tx.put(key, boundary);
        }
      }
      counts.paidChainsWithoutFirstPaymentEvidence += Number(Boolean(chain.paid && !chain.initialPaid && !chain.converted)) - Number(hadUnknown);
      summary.lastObservedAt = Math.max(summary.lastObservedAt || 0, now);
      await tx.put(receiptKey, { ...receipt, product: fact.product, chainHash });
      await tx.put(chainKey, chain);
      await tx.put(prefix + 'summary', summary);
    }
    await tx.put(markerKey, marker);
    return marker;
  });
}
