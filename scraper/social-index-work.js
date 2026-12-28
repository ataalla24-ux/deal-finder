import {openCollectorState,discoveryVersion,archivedCollectorRows} from './discovery-collector-state.js';
import {hasDiscoveryStateKey,loadDiscoveryState} from './discovery-work-state.js';
import {normalizeInstagramTavilyUrl,INSTAGRAM_TAVILY_SOURCE} from './instagram-tavily-index.js';
import {publicVideoTarget} from './tiktok-public-index.js';

const source='social-tavily-index';
const targets={instagram:['instagram-ai'],tiktok:['tiktok-browser','tiktok-import']};
const canonical=(platform,url)=>platform==='instagram'?normalizeInstagramTavilyUrl(url):publicVideoTarget(url)?.url;
const enabled=options=>hasDiscoveryStateKey(options.key??process.env.DISCOVERY_STATE_KEY);

// An index row proves only that a URL was returned. Never carry snippets,
// tracking strings, API keys or prices into a downstream collector.
export function socialIndexWork(options={}) {
  const work=options.state||openCollectorState(source,options);
  const onIndexRows=(rows,{platform,receipt})=>{
    for(const result of rows) {
      const url=canonical(platform,result?.url)||'';
      const id=url||discoveryVersion([platform,result?.url??null]);
      const row=work.receive(platform+':'+id,{platform,url,receipt},[platform,id,receipt]);
      if(!row) continue;
      if(!receipt) work.defer(row,'provider-hold');
      else if(!url && result?.url) work.close(row,'unsupported-index-url');
      else work.defer(row,url?'original-needed':'metadata-missing');
    }
    work.checkpoint();
  };
  function reconcile() {
    if(enabled(options)) {
      for(const [platform,names] of Object.entries(targets)) {
        const confirmed=new Set();
        for(const target of names) {
          const next=loadDiscoveryState(target,options);
          if(!next) continue;
          const archived=archivedCollectorRows(target,next);
          for(const row of [...next.queue.filter(row=>!archived.has(row)),...next.outbox,...Object.values(next.decisions||{})]) {
            const url=canonical(platform,row.item?.url||row.item?.data?.url||row.deal?.url);
            if(url) confirmed.add(url);
          }
        }
        for(const row of work.pending()) {
          if(row.item.platform!==platform||!row.item.receipt||!row.item.url) continue;
          if(confirmed.has(row.item.url)) work.close(row,'confirmed-downstream-input',true);
          else if(!fresh(row,options.now??new Date())) work.defer(row,'age-window-unreviewed');
        }
      }
    }
    return work.checkpoint();
  }
  return {onIndexRows,reconcile};
}

function fresh(row,now) {
  const age=+now-Date.parse(row.firstSeenAt);
  return age>=0 && age<(row.item.platform==='instagram'?168:48)*3600000;
}

export function savedIndexLeads(platform,options={}) {
  if(!enabled(options)) return [];
  const state=loadDiscoveryState(source,options);
  if(!state) return [];
  const archived=archivedCollectorRows(source,state);
  return state.queue.filter(row=>!archived.has(row) && row.item?.platform===platform && row.item.receipt===true && row.item.url
    && canonical(platform,row.item.url)===row.item.url && fresh(row,options.now??new Date()))
    .map(row=>platform==='instagram'?{url:row.item.url,indexedAt:row.firstSeenAt,source:INSTAGRAM_TAVILY_SOURCE}
      :{url:row.item.url,firstSeenAt:row.firstSeenAt,sources:['tavily']});
}
