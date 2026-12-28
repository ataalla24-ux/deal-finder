// One Durable Object per legacy FF code. A client reports first launch.
// This is neither a verified Store installation nor an RM purchase receipt.
const TTL = 7 * 86400000;
const MIN_CONFIRM_DELAY_MS = 15000;
const launches = new Set(['ios-first-launch', 'android-first-launch']);
const pendingKey = (time, visitor) => 'pending:' + String(time).padStart(15,'0') + ':' + visitor;
function summary(meta) {
  const count = meta.installs;
  // Do not revoke an already earned legacy unlock during migration.
  const eligible = meta.legacyEligible || count >= 2;
  return { code:meta.code, installs:count, installsCount:count, isEligible:eligible,
    eligibleForPro:eligible, latestInstallAt:meta.latestInstallAt || null };
}
function fromLegacy(record) {
  const old = Array.isArray(record.installs) ? record.installs : [];
  const confirmed = old.filter(x => launches.has(x?.installSource) && x.visitorId);
  const legacyVisitors = [...new Set(confirmed.map(x => x.visitorId))];
  return { code:record.code, inviterDeviceId:record.inviterDeviceId, legacyVisitors, legacyEligible:old.length >= 2,
    installs:legacyVisitors.length, latestInstallAt:confirmed.reduce((n,x)=>Math.max(n,Number(x.completedAt)||0),0) };
}
const result = (data,status=200) => Response.json({ok:status<400,...data},{status});
const invalid = (error,status) => result({error},status);

export class ReferralClaims {
  constructor(ctx, env) { this.storage=ctx.storage; this.env=env; }
  now() { return Date.now(); }
  async alarm() {
    await this.storage.transaction(async tx => {
      const now = Date.now();
      const page = await tx.list({prefix:'pending:',limit:100});
      for (const [key,entry] of page) {
        if (entry.expiresAt > now) { await tx.setAlarm(entry.expiresAt); return; }
        const current = await tx.get(entry.key);
        if (current?.expiresAt === entry.expiresAt) await tx.delete(entry.key);
        await tx.delete(key);
      }
      if (page.size===100) await tx.setAlarm(now+1000);
    });
  }
  async fetch(request) {
    const {action,code,visitorId,inviterDeviceId,claimToken,installSource,appDeviceId} = await request.json();
    const legacy = !await this.storage.get('meta') && await this.env.REFERRAL_KV.get('referral:code:'+code,'json');
    const key='visitor:'+visitorId;
    // Carry over an in-flight clipboard handoff from the pre-migration worker.
    let oldClaim, oldToken;
    if (action.startsWith('claim/') && !await this.storage.get(key)) {
      oldToken = claimToken || await this.env.REFERRAL_KV.get('referral:pending:'+code+':'+visitorId);
      if (oldToken) oldClaim = await this.env.REFERRAL_KV.get('referral:claim:'+oldToken,'json');
    }
    const now=this.now();
    const transferable = oldClaim?.visitorId===visitorId && oldClaim.code===code &&
      Number.isFinite(oldClaim.startedAt) && oldClaim.startedAt+TTL > now;
    return this.storage.transaction(async tx=>{
      let meta=await tx.get('meta');
      if (!meta && legacy?.inviterDeviceId) {
        meta=fromLegacy({...legacy,code});
        await tx.put('meta',meta);
      }
      if (action==='register') {
        if (meta && meta.inviterDeviceId!==inviterDeviceId) return invalid('Referral code already belongs to another device',409);
        if (!meta) {
          meta=fromLegacy({code,inviterDeviceId});
          await tx.put('meta',meta);
        }
        return result(summary(meta));
      }
      if (!meta) return invalid('Referral code not found',404);
      if (action==='status') return result(summary(meta));
      if (meta.inviterDeviceId===visitorId) return invalid('Inviter cannot claim own referral',403);
      const entry=await tx.get(key);
      if (entry?.completedAt || meta.legacyVisitors.includes(visitorId)) return result({alreadyClaimed:true,...summary(meta)});
      if (action==='claim/start') {
        if (entry?.expiresAt>now) return result({code,claimToken:entry.token,alreadyPending:true,startedAt:entry.startedAt});
        const resume = transferable && oldClaim.status === 'pending';
        const token=resume ? oldToken : crypto.randomUUID();
        const startedAt=resume ? oldClaim.startedAt : now;
        const expiresAt=startedAt+TTL;
        await tx.put(key,{token,startedAt,expiresAt});
        await tx.put(pendingKey(expiresAt,visitorId),{key,expiresAt});
        const alarm=await tx.getAlarm();
        if (!alarm || alarm>expiresAt) await tx.setAlarm(expiresAt);
        return result({code,claimToken:token,startedAt});
      }
      const valid = entry ? entry.expiresAt>now && entry.token===claimToken
        : transferable;
      if (!valid) return invalid('Claim is missing, expired or does not match',404);
      if (!launches.has(installSource)) return result({code,pending:true,completed:false});
      if (!appDeviceId) return invalid('Missing app device ID',400);
      if (meta.inviterDeviceId.toLowerCase()===appDeviceId.toLowerCase()) return invalid('Self referral',403);
      if (now-(entry || oldClaim).startedAt < MIN_CONFIRM_DELAY_MS) return invalid('Confirm too early',429);
      const deviceKey='device:'+appDeviceId.toLowerCase();
      if (await tx.get(deviceKey)) return result({alreadyClaimed:true,...summary(meta)});
      await tx.put(deviceKey,true);
      if (entry) await tx.delete(pendingKey(entry.expiresAt,visitorId));
      await tx.put(key,{completedAt:now});
      meta.installs++;
      meta.latestInstallAt=Math.max(now,meta.latestInstallAt || 0);
      await tx.put('meta',meta);
      return result({completed:true,...summary(meta)});
    });
  }
}
