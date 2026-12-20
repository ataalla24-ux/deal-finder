// Failed private intake cannot authorize public progress. Provider observations
// are different: their usage and waiting periods still apply after a failed push.
const later = (a,b) => (Date.parse(a)||0)>=(Date.parse(b)||0)?a:b;
const future = (value,now) => Number.isFinite(Date.parse(value)) && Date.parse(value)>+now;
const iso = value => new Date(Date.parse(value)).toISOString();
const longerHold = (a,b,field) => (Date.parse(a?.[field])||0)>(Date.parse(b?.[field])||0)?a:b||a;
function usageUnion(previous=[],current=[]) {
  const result=[...previous],seen=new Map();
  for(const row of previous) {const key=JSON.stringify(row);seen.set(key,(seen.get(key)||0)+1);}
  for(const row of current) {const key=JSON.stringify(row),count=seen.get(key)||0;
    if(count)seen.set(key,count-1);else result.push(row);}
  return result;
}
function failureUnion(previous={},current={}) {
  const result={...previous,...current};
  for(const group of ['accounts','hashtags']) {
    result[group]={...previous?.[group],...current?.[group]};
    for(const [key,row] of Object.entries(previous?.[group]||{}))
      result[group][key]=longerHold(row,result[group][key],'cooldownUntil');
  }
  return result;
}
const codes = new Set(['insufficient_quota','credit_balance_exhausted','billing_hard_limit_reached',
  'billing_not_active','organization_spend_limit_exceeded','project_spend_limit_exceeded',
  'usage_limit_reached','organization_usage_limit_exceeded','rate_limit_exceeded','rate_limit_error']);

export function instagramIntakeSafety({previous,current,backlog=[],modelHold,mediaHoldUntil,now=new Date()}) {
  const retries=Object.create(null);
  for(const entry of [...Object.entries(previous?.retries||{}),...Object.entries(current?.retries||{}),
    ...backlog.map(row=>[String(row.item?.id||''),row.mediaRetry])]) {
    const [id,retry]=entry;
    if(!/^\d+$/.test(id)||!future(retry?.until,now))continue;
    const prior=retries[id];
    retries[id]={until:iso(later(prior?.until,retry.until)),attempts:Math.max(prior?.attempts||1,
      Number.isSafeInteger(retry.attempts)?Math.max(1,Math.min(6,retry.attempts)):1)};
  }
  const holds=[previous?.modelHold,current?.modelHold,modelHold]
    .filter(row=>row?.haltBatch===true&&future(row.retryAt,now))
    .sort((a,b)=>Date.parse(b.retryAt)-Date.parse(a.retryAt));
  const hold=holds[0];
  const media=[previous?.mediaHoldUntil,current?.mediaHoldUntil,mediaHoldUntil]
    .filter(value=>future(value,now)).sort((a,b)=>Date.parse(b)-Date.parse(a))[0];
  return {version:1,retries,...(hold&&{modelHold:{haltBatch:true,retryAt:iso(hold.retryAt),
    code:codes.has(hold.code)?hold.code:'provider-pause',...(hold.needsReceipt===true&&{needsReceipt:true})}}),
    ...(media&&{mediaHoldUntil:iso(media)})};
}

export function applyInstagramIntakeSafety(rows,safety,now=new Date()) {
  return (rows||[]).map(row=>{
    const retry=safety?.retries?.[String(row.item?.id||'')];
    if(!future(retry?.until,now))return row;
    return {...row,mediaRetry:{until:later(row.mediaRetry?.until,retry.until),
      attempts:Math.max(row.mediaRetry?.attempts||1,retry.attempts||1)}};
  });
}

export function preserveFailedInstagramIntake({previous={},current={},now=new Date()}) {
  const result={...previous,version:current.version||previous.version,updatedAt:current.updatedAt,
    // These are actual expenditures and access failures, never completion.
    mediaLlmUsage:usageUnion(previous.mediaLlmUsage,current.mediaLlmUsage),
    sourceFailures:failureUnion(previous.sourceFailures,current.sourceFailures),
    adLibraryFailure:longerHold(previous.adLibraryFailure,current.adLibraryFailure,'retryAt'),
    accountRetryAfter:{...(previous.accountRetryAfter||{}),...(current.accountRetryAfter||{})},
    intakePublicationSafety:instagramIntakeSafety({previous:previous.intakePublicationSafety,
      current:current.intakePublicationSafety,now}),
    intakeProgressPreserved:true};
  for(const [name,until] of Object.entries(previous.accountRetryAfter||{}))
    result.accountRetryAfter[name]=later(until,result.accountRetryAfter[name]);
  // Keep the real attempt clock, but no success summary from uncommitted input.
  if(current.dailyCoverage)result.dailyCoverage={day:current.dailyCoverage.day,
    attemptedAt:{...(previous.dailyCoverage?.day===current.dailyCoverage.day?previous.dailyCoverage.attemptedAt:{}),
      ...current.dailyCoverage.attemptedAt},previousDay:previous.dailyCoverage?.day!==current.dailyCoverage.day
        && previous.dailyCoverage?.summary?{day:previous.dailyCoverage.day,summary:previous.dailyCoverage.summary}
        :previous.dailyCoverage?.previousDay};
  if(current.hashtagRecovery) {
    const prior=previous.hashtagRecovery?.scope===current.hashtagRecovery.scope?previous.hashtagRecovery.reads:{};
    const reads={...prior};
    for(const [tag,read] of Object.entries(current.hashtagRecovery.reads||{}))
      if(read.at>(prior?.[tag]?.at||0))reads[tag]={at:read.at,partial:true};
    result.hashtagRecovery={...current.hashtagRecovery,reads};
  }
  if(current.adLibraryScan) {
    const prior=previous.adLibraryScan?.scope===current.adLibraryScan.scope?previous.adLibraryScan.queries:{};
    const queries={...prior};
    for(const [term,query] of Object.entries(current.adLibraryScan.queries||{})) {
      const old=prior?.[term]||{};
      queries[term]={...query,resumeAfter:old.resumeAfter||'',pagesSinceHead:old.pagesSinceHead||0,
        lastCompletedAt:old.lastCompletedAt||'',retryAt:later(old.retryAt,query.retryAt)||''};
      delete queries[term].lastNewOfferAt;
      if(old.lastNewOfferAt)queries[term].lastNewOfferAt=old.lastNewOfferAt;
    }
    result.adLibraryScan={...current.adLibraryScan,queries};
  }
  result.mediaBacklog=applyInstagramIntakeSafety(previous.mediaBacklog,result.intakePublicationSafety,now);
  return result;
}
