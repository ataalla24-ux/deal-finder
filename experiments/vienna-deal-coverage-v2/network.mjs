import https from 'node:https';
import dns from 'node:dns/promises';
import {robotsAllows} from '../vienna-official-deals-v2/fetch.mjs';
import {merchantUrl} from './catalog.mjs';

const UA='FreeFinderViennaCoverage/2.0';
export function isPublicIPv4(ip) {
 const parts=String(ip).split('.');
 if(parts.length!==4||parts.some(x=>!/^(?:0|[1-9]\d{0,2})$/.test(x)||+x>255))return false;
 const [a,b,c]=parts.map(Number);
 return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||
   a===100&&b>=64&&b<=127||a===198&&(b===18||b===19)||a===192&&b===0&&(c===0||c===2)||
   a===198&&b===51&&c===100||a===203&&b===0&&c===113);
}
function getPinned(u, ip, what) {
  return new Promise((resolve,reject)=>{
    const cap=what==='robots'?96_000:1_300_000;
    const req=https.get(u,{
      lookup(_hostname,options,cb){ if(options?.all)cb(null,[{address:ip,family:4}]); else cb(null,ip,4); },
      agent:false, headers:{'user-agent':UA,'accept':what==='robots'?'text/plain':'text/html','accept-encoding':'identity'},
    },res=>{
      const status=res.statusCode;
      if(status!==200){res.destroy();resolve({status,body:'',retryAfter:res.headers['retry-after']});return;}
      if(what==='page' && !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(res.headers['content-type']||'')){
        res.destroy();reject(Error('non-html'));return;
      }
      if(Number(res.headers['content-length']||0)>cap){res.destroy();reject(Error('body-limit'));return;}
      const chunks=[];let total=0;
      res.on('data',v=>{total+=v.length;if(total>cap){req.destroy(Error('body-limit'));return;}chunks.push(v);});
      res.on('end',()=>resolve({status,body:Buffer.concat(chunks).toString('utf8')}));
      res.on('error',reject);
    });
    const timer=setTimeout(()=>req.destroy(Error('timeout')),5500);
    req.once('close',()=>clearTimeout(timer));req.on('error',reject);
  });
}
async function resolvePublic(host) {
  const addresses=await Promise.race([dns.resolve4(host),new Promise((_,reject)=>{
    const t=setTimeout(()=>reject(Error('dns-timeout')),3000);t.unref();
  })]);
  if(!addresses.length||addresses.some(ip=>!isPublicIPv4(ip)))throw Error('non-public-dns');
  return addresses[0];
}

export function retryUntil(value, defaultDelay, now=Date.now()) {
  const x=String(value??'').trim();
  const requested=/^\d{1,12}$/.test(x)?now+Number(x)*1000:Date.parse(x);
  return Math.max(now+defaultDelay,Number.isFinite(requested)?requested:0);
}
export function createReader({targets,limit=300,request=getPinned,resolve=resolvePublic,spacing=850,cooldowns={}}={}) {
  if(!Number.isInteger(limit)||limit<1||limit>300)throw Error('bad-page-budget');
  const sites=new Set(targets.map(x=>new URL(x.url).origin)), hosts=new Map();
  const metrics={pageRequests:0,robotsRequests:0,pausedHosts:0,contentPagesFetched:0};
  const pages=new Map();
  const nextCooldowns=Object.fromEntries(Object.entries(cooldowns||{}).filter(([host,at])=>
    /^[a-z0-9.-]+$/.test(host)&&Number.isFinite(at)&&at>Date.now()).slice(0,2000));
  function pause(state) {if(!state.pause){state.pause=true;metrics.pausedHosts++;}}
  function retryLater(u,state,response){
    pause(state);
    const delay=[401,403].includes(response.status)?7*864e5:864e5;
    nextCooldowns[u.hostname]=Math.max(nextCooldowns[u.hostname]||0,retryUntil(response.retryAfter,delay));
  }
  function host(u) {
    if(!hosts.has(u.origin)){
      const s={pause:false,stamp:0,chain:Promise.resolve()};
      s.rules=(async()=>{
        try {
          s.ip=await resolve(u.hostname);
          if(!isPublicIPv4(s.ip))throw Error('non-public-dns');
          metrics.robotsRequests++;
          s.stamp=Date.now();
          const response=await request(new URL('/robots.txt',u),s.ip,'robots');
          if(response.status===404||response.status===410)return '';
          if(response.status!==200){
            if([401,403,429,503].includes(response.status))retryLater(u,s,response);
            else pause(s);
            throw Error('robots-http-'+response.status);
          }
          return response.body;
        }catch(e){pause(s);return {error:e.message};}
      })();
      hosts.set(u.origin,s);
    }
    return hosts.get(u.origin);
  }
  function read(value) {
    const url=merchantUrl(value);
    if(!url)return Promise.resolve({reason:'outside-allowed-url'});
    if(pages.has(url))return pages.get(url);
    const u=new URL(url);
    if(!sites.has(u.origin))return Promise.resolve({reason:'outside-registry-host'});
    if(metrics.pageRequests>=limit)return Promise.resolve({reason:'page-limit'});
    if(nextCooldowns[u.hostname]>Date.now())return Promise.resolve({reason:'known-cooldown'});
    const s=host(u);
    const task=s.chain.then(async()=>{
      const rules=await s.rules;
      if(s.pause||rules?.error)return {reason:rules?.error||'host-paused'};
      if(!robotsAllows(rules,u,UA))return {reason:'robots-disallowed'};
      const wait=spacing-(Date.now()-s.stamp);
      if(wait>0)await new Promise(r=>setTimeout(r,wait));
      if(metrics.pageRequests>=limit)return {reason:'page-limit'};
      metrics.pageRequests++;s.stamp=Date.now();
      try{
        const r=await request(u,s.ip,'page');
        if([401,403,429,503].includes(r.status))retryLater(u,s,r);
        if(r.status!==200)return {pageAttempted:true,reason:'http-'+r.status};
        if(/<title>[^<]*(?:just a moment|access denied|attention required|captcha)[^<]*<\/title>/i.test(r.body)){
          retryLater(u,s,{status:403});return {pageAttempted:true,reason:'challenge-page'};
        }
        metrics.contentPagesFetched++;
        return {pageAttempted:true,text:r.body};
      }catch(e){return {pageAttempted:true,reason:e.message};}
    });
    s.chain=task.catch(()=>{});
    pages.set(url,task);
    return task;
  }
  return {read,metrics,cooldowns:nextCooldowns};
}
