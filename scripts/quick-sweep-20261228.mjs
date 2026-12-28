// Read-only December sweep. Only aggregate counts and keyed opaque membership
// tokens may leave the job. No network client, ad URL, receipt or post export.
import {listDiscoverySources,loadDiscoveryState,readViennaPageContent,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archiveCut,archiveCommit,archiveToken,archiveGuard,needsSettlement} from '../scraper/discovery-archive.js';
import {quickLook,quickLookText} from '../scraper/discovery-quick-look.js';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const retired=new Set(['age-window-unreviewed','version-changed','superseded-version','review-window-ended']);
const blocked=new Set(['historical-current-proof-required','metadata-missing']);
const valid=['strong','possible','no-signal','excluded','unclear'];
const clock=Date.parse(archiveCut);
const src=new Set(('apify-discovery apify-import churches firecrawl2 firecrawl4 firecrawl5 flights food-providers food3 gastro2 gutscheine instagram-ai instagram-daily joe member-benefits meta-instagram power social-tavily-index vienna-merchants vienna-promo-radar vienna-websites wien-combined tiktok-browser tiktok-import google freikirchen').split(' '));
const score=()=>Object.fromEntries('scanned strong possible no-signal excluded unclear detailed benefit timeConflict unrelated noClearBenefit weakContext linked protected archived recent'.split(' ').map(k=>[k,0]));
const normalize=s=>s.toLowerCase().normalize('NFKC').replace(/\s+/gu,' ').trim();
const advantage=/(?<!\d)(?:1\s*\+\s*1|2\s*(?:f[üu]r|zum preis von|for)\s*1|(?:100|[2-9]\d)\s*%(?:\s*(?:rabatt|sparen|off|günstiger|ermäßigung|auf|discount))?|gratis\b|kostenlos(?:e[nrms]?)?\b|geschenkt\b|umsonst\b|free\b)/giu;
const unrelated=/^(?:\s|[-:(),])*(?:wlan|wi-?fi|parken|parkplatz|zustellung|lieferung|versand|shipping|delivery|download|newsletter|stornierung|app|eintritt für kinder|abholung|anmeld\w*|reservierung|gluten|zucker|laktose|beratung|zugang)\b/iu;
const preceding=/(?:lieferung|versand|zustellung|delivery|app|reservierung|wlan|wi-?fi|parken|alkohol|gluten|zucker|laktose|dairy|sugar|fat|alcohol|nut|hassle|stress|barrier|tax|nicht|kein(?:e[nrms]?)?)\s*[-:]?\s*$/iu;
const quality=/gewinnspiel|verlosung|teilnahmeschluss|vorteilsclub|markiere.{0,30}freund|mit etwas gl[üu]ck|win a|cocktails?|happy hour|spritzer|prosecco|bier\b|vodka|weinglas|gl[üu]hwein|jackpot/iu;
const item=/kaffee|caff[eè]|coffee|cappuccino|latte|frühstück|espresso|matcha|bubble.?tea|eis(?:creme|kugel)?\b|pizza|pizz[ei]n|schnitzel|keb[ao]p|kebab|döner|dürüm|burger|wrap\b|sandwich|bagel|kuchen|torte|brunch|lunch|croissant|kipferl|pasta|ramen|nudel|bowl|sushi|snack|schoko|speis[en]+|getränk|gericht|dessert|backware|portion|gebäck|hot.?dog|falafel|restaurant|filiale|hotel|übernachtung|eintritt|ticket|gutschein|guthaben|produkt/iu;
const place=/(?:\bwien\b|\bvienna\b|wiener|#wien|#vienna|\b1(?:0[1-9]|1\d|2[0-3])0\b)/iu;
const time=/(?:\bbis(?: zum)?|\bendet(?: am)?|\bnur am)\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(20\d\d)\b/gi;
export function detail(text,row) {
  const clean=normalize(text);
  let best='noClearBenefit';
  const date=Date.parse(row.item?.timestamp);
  const local=place.test(clean)||Boolean(row.context?.account?.address?.match?.(place));
  const recent=Number.isFinite(date) && date<=clock && clock-date<86400000;
  for(const match of clean.matchAll(advantage)){
    const pos=match.index, end=pos+match[0].length;
    const before=clean.slice(Math.max(0,pos-85),pos),after=clean.slice(end,end+100);
    const nearby=before+match[0]+after;
    if(quality.test(nearby)||unrelated.test(after)||preceding.test(before)||
       (/^\d+\s*%$/.test(match[0])&&!/[-−–]\s*$|rabatt|sparen|günstiger|ermäßigung|discount|preisvorteil|reduziert|geschenkt/.test(before)
        && !/^\s*(?:rabatt|sparen|auf|off)/.test(after))){
      if(best==='noClearBenefit')best='unrelated';
      continue;
    }
    const dates=[...nearby.matchAll(time)];
    if(dates.some(([,d,m,y])=>Date.UTC(+y,+m-1,+d,22,59,59)<clock)
        ||(!recent&&/\bnur heute\b|\bonly today\b/.test(nearby))){
      if(['noClearBenefit','unrelated'].includes(best))best='timeConflict';
      continue;
    }
    if(!local||!item.test(nearby)||/(?:mindestbestellwert|vorbehaltlich|liefergebühr|bis zu\s*$|solange der vorrat|nur für neukunden)/i.test(nearby)){
      best='weakContext';continue;
    }
    return 'benefit';
  }
  return best;
}
export function collect({root,secret=process.env.DISCOVERY_STATE_KEY}={}){
  const summary={},tags=[],unique=new Set(),total=score(), allRefs=[];
  const opts={root,key:secret};
  for(const source of listDiscoverySources(opts)){
    if(!src.has(source))throw Error('unknown-source');
    const state=loadDiscoveryState(source,opts);
    if(!state||!Array.isArray(state.queue)||!Array.isArray(state.outbox))throw Error('invalid-input');
    const pending=new Set(state.receiptPending||[]);
    if(state.inFlight)pending.add(discoveryReceiptKey(state.inFlight.key,state.inFlight.version));
    const s=summary[source]=score();
    for(const row of state.queue){
      if(retired.has(row.reason)||row.parked||blocked.has(row.reason))continue;
      if(!Number.isFinite(Date.parse(row.firstSeenAt)))throw Error('missing-date');
      if(Date.parse(row.firstSeenAt)>clock){s.recent++;continue;}
      const key=discoveryReceiptKey(row.key,row.version);
      if(!row.key||!row.version||unique.has(source+'#'+key))throw Error('duplicate-input');
      unique.add(source+'#'+key);
      if(row.children?.length)s.linked++;
      const optsPage={readPage:r=>readViennaPageContent(r,opts)};
      const label=quickLook(source,row,optsPage);
      if(!valid.includes(label))throw Error('invalid-result');
      s.scanned++;s[label]++;
      if(['strong','possible'].includes(label)){
        const review=detail(quickLookText(source,row,optsPage),row);
        s.detailed++;s[review]++;
      }
      if(pending.has(key)||needsSettlement(row)||state.receipts?.[key]?.stage==='candidate-retained')s.protected++;
      const tag=archiveToken(source,row.key,row.version,secret);
      tags.push(tag);
      allRefs.push([source,row.key,row.version]);
    }
    if(s.scanned!==valid.reduce((sum,k)=>sum+s[k],0)||s.detailed!==s.strong+s.possible
       ||s.detailed!==s.benefit+s.unrelated+s.weakContext+s.timeConflict+s.noClearBenefit)throw Error('unbalanced');
    s.archived=s.scanned-s.protected;
    for(const k of Object.keys(total))total[k]+=s[k];
  }
  const bytes=JSON.stringify({version:1,snapshot:archiveCommit,cut:archiveCut,tags:tags.sort()})+'\n';
  const hash=createHash('sha256').update(bytes).digest('hex');
  const lookup=archiveGuard(bytes,hash);
  if(!allRefs.every(([source,key,version])=>lookup(source,key,version,secret)))throw Error('missing-reference');
  return {bytes,audit:{hash,snapshot:archiveCommit,cut:archiveCut,summary,total}};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {
    if(process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_REPOSITORY!=='ataalla24-ux/deal-finder'
        ||process.env.GITHUB_RUN_ATTEMPT!=='1'||process.env.GITHUB_EVENT_NAME!=='push'
        ||process.env.GITHUB_REF!=='refs/heads/codex/quick-sweep-20261228') throw Error('unapproved-context');
    const {bytes,audit}=collect();
    if(audit.total.scanned<1000||Object.keys(audit.summary).length<20)throw Error('incomplete');
    fs.mkdirSync('sweep-proof',{mode:0o700});
    fs.writeFileSync('sweep-proof/tags.json',bytes,{flag:'wx',mode:0o600});
    fs.writeFileSync('sweep-proof/report.json',JSON.stringify(audit,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log('Sweep totals',JSON.stringify(audit.total),audit.hash);
  }catch{console.error('No result. Snapshot, input, context or aggregate verification failed.');process.exitCode=1;}
}
