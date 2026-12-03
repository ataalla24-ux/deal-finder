import {allowedPublicUrl} from './sources.mjs';

const USER_AGENT='FreeFinderOfficialDealsReview/2.0';
const escape = s => s.replace(/[|\\{}()[\]^$+?.]/g,'\\$&');
export function robotsAllows(text, url, agent=USER_AGENT) {
  const groups=[];
  let group, seenRule=false;
  for (const raw of text.split(/\r?\n/)) {
    const [,key,value] = (raw.split('#')[0].trim().match(/^([^:]+):\s*(.*)$/)||[]);
    if (!key) continue;
    const k=key.toLowerCase(), v=value.trim();
    if(k==='user-agent') {
      if(!group || seenRule) { group={agents:[],rules:[]}; groups.push(group); seenRule=false; }
      group.agents.push(v.toLowerCase());
    } else if(group && (k==='allow'||k==='disallow') && v) {
      seenRule=true;group.rules.push({allow:k==='allow',pattern:v});
    }
  }
  const matches=g=>g.agents.filter(a=>a==='*'||agent.toLowerCase().startsWith(a)).map(a=>a==='*'?0:a.length);
  const max=Math.max(-1,...groups.flatMap(matches));
  const target=url.pathname+url.search;
  const rules=groups.filter(g=>matches(g).includes(max)).flatMap(g=>g.rules).filter(({pattern})=>{
    const end=pattern.endsWith('$');
    const expr=(end?pattern.slice(0,-1):pattern).split('*').map(escape).join('.*');
    return new RegExp('^'+expr+(end?'$':'')).test(target);
  });
  rules.sort((a,b)=>b.pattern.replace(/[\*$]/g,'').length-a.pattern.replace(/[\*$]/g,'').length||Number(b.allow)-Number(a.allow));
  return rules[0]?.allow??true;
}

export function createPublicReader({request=fetch,budget=17,delay=650,byteLimit=2_200_000}={}) {
  const robots=new Map(), stopped=new Set(), visited=new Map(), metrics={requests:0,pageRequests:0,robotsRequests:0,blockedHosts:0};
  const get=async (url, maxBytes, robotsRequest=false)=>{
    if(!allowedPublicUrl(url)) throw Error('url-out-of-scope');
    const {origin}=new URL(url);
    if(stopped.has(origin)) throw Error('host-paused');
    if(metrics.requests>=budget) throw Error('request-budget');
    if(delay && metrics.requests) await new Promise(resolve=>setTimeout(resolve,delay));
    metrics.requests++;
    metrics[robotsRequest ? 'robotsRequests' : 'pageRequests']++;
    const response=await request(url,{redirect:'manual',signal:AbortSignal.timeout(6500),
      headers:{'user-agent':USER_AGENT,accept:robotsRequest?'text/plain':'text/html'}});
    if([401,403,429,503].includes(response.status)) {stopped.add(origin);metrics.blockedHosts=stopped.size;}
    if(response.status===404 && robotsRequest) return '';
    if(!response.ok || response.status!==200) throw Error('http-'+response.status);
    if(!robotsRequest && !String(response.headers.get('content-type')).includes('text/html')) throw Error('unexpected-content-type');
    if(Number(response.headers.get('content-length'))>maxBytes) throw Error('response-too-large');
    if(!response.body) throw Error('empty-response');
    const reader=response.body.getReader(), chunks=[];
    let size=0;
    for(;;) {
      const {value,done}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>maxBytes){await reader.cancel();throw Error('response-too-large');}
      chunks.push(Buffer.from(value));
    }
    const html=Buffer.concat(chunks).toString('utf8');
    if(!robotsRequest && /<title>[^<]*(?:just a moment|access denied|attention required|captcha)[^<]*<\/title>/i.test(html)) {
      stopped.add(origin);metrics.blockedHosts=stopped.size;throw Error('challenge-page');
    }
    return html;
  };
  return {metrics,read(url){
    if(visited.has(url))return visited.get(url);
    const task=(async()=>{
      if(!allowedPublicUrl(url))throw Error('url-out-of-scope');
      const u=new URL(url);
      if(!robots.has(u.origin))robots.set(u.origin,get(u.origin+'/robots.txt',80_000,true));
      if(!robotsAllows(await robots.get(u.origin),u))throw Error('robots-disallowed');
      return get(url,byteLimit);
    })();
    visited.set(url,task);
    return task;
  }};
}
