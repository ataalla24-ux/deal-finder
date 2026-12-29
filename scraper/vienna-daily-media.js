// Local, private leads only. A read or an OCR result cannot close a page,
// authorize an attachment fetch, validate terms or release a Slack draft.
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
import {load} from 'cheerio';
import {archivedCollectorRows} from './discovery-collector-state.js';
import {discoveryReceiptKey, readViennaPageContent} from './discovery-work-state.js';
import {researchUrl} from './vienna-location-research.js';
import {merchantCoverageWebsite} from './vienna-merchant-discovery.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const token=r=>discoveryReceiptKey(r.key,r.version);
const promo=/gratis|kostenlos|[12]\s*\+\s*[12]|rabatt|gutschein|coupon|sparpreis|eröffnung|aktion|angebot|special|deal|\d\s*%/i;
const challenge=/captcha|cf-chl-|access denied|enable javascript|just a moment|zugriff verweigert/i;
const hex=/^[0-9a-f]{64}$/;
const png=Buffer.from([137,80,78,71,13,10,26,10]);
const imageType=t=>t==='image/png'||t==='image/jpeg';
const pdf='application/pdf';
const size=2_500_000;
const version=1;

function valid(data,type) {
  if(!Buffer.isBuffer(data)||data.length<32||data.length>size)return false;
  if(type===pdf)return data.subarray(0,5).toString()==='%PDF-' &&
    /%%EOF\s*$/.test(data.subarray(-128).toString('latin1')) &&
    !/\/(?:Encrypt|JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia|AcroForm)\b/.test(data.toString('latin1'));
  if(type==='image/jpeg')return data[0]===255&&data[1]===216&&data[2]===255&&data.readUInt16BE(data.length-2)===0xffd9;
  return type==='image/png'&&data.subarray(0,8).equals(png)&&data.subarray(12,16).toString()==='IHDR'
    &&data.readUInt32BE(16)*data.readUInt32BE(20)<=6_000_000;
}

// Same namespace model as the venue menu reader. Only fixed executable
// paths, public libraries, language and font data are mounted. No host files,
// shell, network, inherited environment, temporary output or unsafe fallback.
function isolated(command,args,input,deadline,binary=false) {
  const ms=Math.min(2500,Math.floor(deadline-performance.now()));
  const exe='/usr/bin/'+command;
  if(ms<1 || process.platform!=='linux'||!existsSync(exe))return null;
  const mounts=[exe,'/usr/lib','/usr/lib64','/lib','/lib64','/etc/ld.so.cache','/etc/fonts',
    '/usr/share/fonts','/usr/share/poppler','/usr/share/tesseract-ocr']
    .filter(f=>existsSync(f)).flatMap(f=>['--ro-bind',f,f]);
  const result=spawnSync('/usr/bin/prlimit',['--as=268435456','--cpu=2','--nofile=64','--fsize=0','--core=0','--',
    '/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--clearenv','--cap-drop','ALL',
    '--setenv','HOME','/nonexistent','--setenv','OMP_THREAD_LIMIT','1','--dev','/dev',...mounts,'--',exe,...args],
  {input,env:{},cwd:'/',killSignal:'SIGKILL',timeout:ms,maxBuffer:binary?size:131072});
  if(result.status!==0||result.error||!result.stdout)return null;
  return binary?result.stdout:result.stdout.toString('utf8');
}
export function localMediaText(data,type,deadline) {
  if(!valid(data,type))return null;
  const ocr=bytes=>isolated('tesseract',['stdin','stdout','-l','deu+eng','--psm','6'],bytes,deadline);
  if(imageType(type))return ocr(data);
  const text=isolated('pdftotext',['-f','1','-l','6','-layout','-enc','UTF-8','-','-'],data,deadline);
  if(text===null||text.trim())return text;
  // A scan of the first page is only a lead. Never extrapolate it to the
  // rest of a document, including prices or dates on other pages.
  const rendered=isolated('pdftoppm',['-f','1','-l','1','-singlefile','-scale-to','1300','-png','-'],data,deadline,true);
  return valid(rendered,'image/png')?ocr(rendered):null;
}

function contents(row,options) {
  const encoded=readViennaPageContent(row,options);
  return gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:size});
}
function targets(bytes,item) {
  const assets=[],links=new Set(),references=new Set();
  if(item.type===pdf||imageType(item.type))return {assets:[{data:bytes,type:item.type}],links};
  if(item.type!=='text/html')return {assets,links};
  const text=bytes.toString('utf8');
  if(/[\0\ufffd]/.test(text))return {assets,links,held:true};
  const $=load(text);
  $('script,style,noscript,template,svg,iframe,[hidden],[inert],[aria-hidden=true i]').remove();
  if(challenge.test($('body').text()) || $('base[href]').length)return {assets,links,held:true};
  const blockedLinks=$('meta[name=robots i]').toArray().some(el=>/\b(?:none|nofollow)\b/i.test(el.attribs.content));
  for(const node of $('img,a[href],object[data],embed[src]').toArray()){
    const a=node.attribs;
    const label=[a.alt,a.title,a['aria-label'],node.name==='a'?$(node).text()+' '+($(node).find('img').first().attr('alt')||''):''].join(' ').slice(0,500);
    const raw=(a.href||a['data-src']||a.src||a.data||'').trim();
    if(!raw||a.role==='presentation'||/\b(?:tracking|logo|favicon|pixel|spacer)\b/i.test(label))continue;
    if(/^data:/i.test(raw)){
      const match=/^data:(image\/(?:png|jpeg)|application\/pdf);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(raw);
      if(!match || match[2].length>size*4/3)continue;
      const data=Buffer.from(match[2],'base64');
      if(data.toString('base64')===match[2])assets.push({data,type:match[1].toLowerCase(),priority:promo.test(label)});
      continue;
    }
    if(/^(?:https?:|\/|\.\/|[a-z0-9])/i.test(raw) && (node.name==='img' || /\.(pdf|jpg|jpeg|png)(?:[?#]|$)/i.test(raw))
       && (promo.test(raw+' '+label)||!label.trim()||/\.pdf(?:[?#]|$)/i.test(raw)))references.add(hash(raw));
    if(blockedLinks || /\b(?:nofollow|sponsored|ugc)\b/i.test(a.rel||'') ||
       raw.length>500 || /[?#\\\s\p{Cc}]/u.test(raw) || !promo.test(raw+' '+label))continue;
    let url;
    try{url=new URL(raw,item.url);}catch{continue;}
    if(url.origin!==new URL(item.url).origin || merchantCoverageWebsite(url.href)!==url.href || url.href===item.url)continue;
    // Only rank independently scheduled merchant pages. Binary targets
    // excluded by researchUrl remain unresolved. Never request a new URL.
    if(researchUrl(url.href)===url.href)links.add(hash(url.href));
  }
  return {assets:assets.sort((a,b)=>Number(Boolean(b.priority))-Number(Boolean(a.priority))),links,references:references.size};
}

const eligible=r=>r&&!r.parked&&!r.model&&!r.deal&&!r.item?.deal&&
  ['media-or-evidence-missing','verification-required','page-unavailable'].includes(r.reason);
function pageFor(row,byId,archive) {
  let page=row;
  for(let n=0;!page.item?.content && n<8;n++){
    if(!page.parent || page.item?.pageVersion!==page.parent.version||page.key!==page.parent.key+'#unresolved')return;
    const parent=byId.get(token(page.parent));
    if(!parent||parent.parked||archive.has(parent)||parent.reason!=='child-pending'
        || !parent.children?.some(c=>token(c)===token(page)))return;
    page=parent;
  }
  const i=page.item;
  if(i?.content && ['homepage','offer'].includes(i.kind) && i.url && i.url===i.finalUrl &&
      researchUrl(i.url)===i.url && hex.test(i.owner))return page;
}

// The authenticated state is read-only unless the ordinary writer opts in.
// Return fixed counters only. Extracted lines stay on the private input row.
export function reviewViennaMedia(state,options={}) {
  if(state?.source!=='vienna-websites'||!Array.isArray(state.queue))throw Error('invalid-vienna-media-source');
  const deadline=performance.now()+15000;
  const summary={eligible:0,checked:0,unavailable:0,held:0,linkedPages:0,images:0,pdfs:0,
    attempted:0,reused:0,readable:0,signals:0,toolDeferred:0,invalid:0,externalRefs:0,pagesWithExternalRefs:0,recorded:0,capacityHeld:0,deadlineHeld:0};
  const archived=archivedCollectorRows(state.source,state);
  const byId=new Map(state.queue.map(r=>[token(r),r]));
  const rows=state.queue.filter(r=>eligible(r)&&!archived.has(r));
  summary.eligible=rows.length;
  const memo=new Map();
  // Fairly rotate past expensive or unsupported media on subsequent runs.
  rows.sort((a,b)=>(Date.parse(a.mediaInspection?.at)||0)-(Date.parse(b.mediaInspection?.at)||0));
  let allowance=options.attach?Math.min(512*1024,96*1024*1024-Buffer.byteLength(JSON.stringify(state))):0;
  const at=new Date().toISOString();
  for(const row of rows){
    if(performance.now()>=deadline){summary.deadlineHeld++;continue;}
    const page=pageFor(row,byId,archived);
    if(!page){summary.unavailable++;continue;}
    let found;
    try{found=targets(contents(page,options),page.item);}catch{summary.unavailable++;continue;}
    summary.checked++;
    if(found.held){summary.held++;continue;}
    if(found.references){summary.externalRefs+=found.references;summary.pagesWithExternalRefs++;}
    const prior=row.mediaInspection;
    const result={version,at,page:page.version,revision:row.version,
      links:[...found.links].slice(0,12),assets:[]};
    summary.linkedPages+=result.links.length;
    const seen=new Set();
    for(const {data,type} of found.assets) {
      if(!valid(data,type)){summary.invalid++;continue;}
      const digest=hash(data);
      if(seen.has(digest)) continue;
      seen.add(digest);
      if(type===pdf)summary.pdfs++;else summary.images++;
      const cached=prior?.version===version&&prior.page===page.version&&prior.revision===row.version
        &&prior.assets?.find(r=>r.digest===digest&&r.type===type);
      let receipt=cached||memo.get(digest);
      if(receipt)summary.reused++;
      else{
        if(performance.now()>=deadline){summary.deadlineHeld++;break;}
        summary.attempted++;
        let text;
        try{text=(options.inspect??localMediaText)(data,type,deadline);}catch{ text=null; }
        if(typeof text!=='string'){summary.toolDeferred++;continue;}
        const line=text.split(/[\n\r\f]+/).find(s=>promo.test(s))?.trim().slice(0,320);
        receipt={digest,type,readable:!!text.trim(),...(line&&{hint:line})};
      }
      memo.set(digest,receipt);
      if(receipt.readable)summary.readable++;
      if(receipt.hint)summary.signals++;
      if(result.assets.length<12)result.assets.push(receipt);
    }
    if(!options.attach||(!result.links.length&&!found.assets.length))continue;
    if(prior?.version===version&&prior.page===page.version&&prior.revision===row.version
        && prior.assets?.length && result.assets.length<prior.assets.length)continue;
    if(prior&&JSON.stringify({...prior,at})===JSON.stringify(result)&&result.assets.length===seen.size)continue;
    const cost=Buffer.byteLength(JSON.stringify(result))+64;
    if(cost>allowance){summary.capacityHeld++;continue;}
    allowance-=cost;
    row.mediaInspection=result;
    summary.recorded++;
  }
  return {summary};
}

// An attachment may point to a normal offer page. It can only break a tie
// between independently admitted URLs. No URL is reconstructed from a hash.
export function mediaPagePriorities(state,now) {
  const hints=new Set();
  if(state?.source!=='vienna-websites'||!Array.isArray(state.queue))return hints;
  const archive=archivedCollectorRows(state.source,state);
  const byId=new Map(state.queue.map(r=>[token(r),r]));
  for(const row of state.queue){
    const inspection=row.mediaInspection;
    if(!eligible(row)||archive.has(row)||inspection?.version!==version||
        !Array.isArray(inspection.links)||inspection.revision!==row.version)continue;
    const page=pageFor(row,byId,archive);
    if(!page||page.version!==inspection.page)continue;
    const age=+now-Date.parse(page.item.observedAt||page.firstSeenAt);
    if(!(age>=0&&age<72*3600000))continue;
    for(const key of inspection.links)if(hex.test(key))hints.add(key);
  }
  return hints;
}
// Only exact links to existing candidates can affect the final tie-break.
// No URLs enter the fetch queue here. No location, date or price is inherited.
export function linkedMerchantPages(states,now) {
  const hashes=new Set();
  for(const state of states) {
    if(!state||!['meta-instagram','instagram-ai','firecrawl2','firecrawl5','apify-discovery','apify-import','social-tavily-index'].includes(state.source))continue;
    const archive=archivedCollectorRows(state.source,state);
    for(const row of state.queue){
      if(row.parked||archive.has(row)||row.model||row.children||row.historicalMedia
        ||['age-window-unreviewed','version-changed','superseded-version','review-window-ended','historical-current-proof-required','metadata-missing'].includes(row.reason))continue;
      const age=+now-Date.parse(row.firstSeenAt);
      if(!(age>=0&&age<7*86400000))continue;
      const item=row.item||{},raw=item.raw||{},d=item.sourceDeal||{};
      const fields=[item.caption,item.snippet,item.description,item.url,raw.url,raw.description,raw.website,
        d.website,d.description,d.officialUrl,...['ad_creative_bodies','ad_creative_link_titles','ad_creative_link_descriptions',
          'ad_creative_link_captions'].flatMap(k=>Array.isArray(item[k])?item[k]:[])];
      for(const field of fields) {
        if(typeof field!=='string'||field.length>6000)continue;
        for(const [url] of field.matchAll(/https:\/\/[^\s"'<>()]+/gu)){
          try {
            const u=new URL(url);
            if(u.username||u.password||u.search||u.hash||u.port||u.pathname==='/'||u.href!==url
              ||/(?:^|\.)(?:instagram\.com|facebook\.com|tiktok\.com|westfield\.com)$/i.test(u.hostname)
              ||!merchantCoverageWebsite(url,'tracking')||researchUrl(url)!==url)continue;
            hashes.add(hash(url));
          }catch{ /* an unparseable hint cannot influence selection */ }
        }
      }
    }
  }
  return hashes;
}
