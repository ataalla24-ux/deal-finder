// Local aggregate report only. No provider, workflow, scraper or Slack actions.
// node scripts/report-instagram-week.mjs --start 2026-12-17T17:00:00+01:00 [--ref origin/main]
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { day, instant, instagramWeek } from '../scraper/instagram-week-metrics.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const report='docs/meta-instagram-report.json', state='docs/meta-instagram-state.json';
const maxRuns=256;
const epoch=ms=>'@'+Math.floor(ms/1000);

export function reportInstagramWeek(args,{cwd=root,now=Date.now()}={}) {
  const {values:v}=parseArgs({args,options:{start:{type:'string'},ref:{type:'string',default:'origin/main'},
    'allow-fetch':{type:'boolean',default:false}}});
  const start=instant(v.start);
  if (!Number.isFinite(start) || !(start<=now) || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,180}$/.test(v.ref)
    || v.ref.includes('..')) throw Error('Invalid start or ref');
  const end=start+7*day;
  const git=(args,allow=false)=>execFileSync('git',['--no-replace-objects',...args],{
    cwd,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','ignore'],
    env:{...process.env,GIT_NO_LAZY_FETCH:allow?'0':'1',GIT_TERMINAL_PROMPT:'0',
      GIT_CONFIG_COUNT:'2',GIT_CONFIG_KEY_0:'gc.auto',GIT_CONFIG_VALUE_0:'0',
      GIT_CONFIG_KEY_1:'maintenance.auto',GIT_CONFIG_VALUE_1:'false'},
  }).trim();
  const sha=git(['rev-parse','--verify','--end-of-options',v.ref+'^{commit}']);
  if (!/^[0-9a-f]{40,64}$/.test(sha)) throw Error('Unavailable commit');
  const history=git(['rev-list','--first-parent','--max-count='+(maxRuns+1),
    '--since='+epoch(start),'--until='+epoch(Math.min(now,end+2*3600000)),sha,'--',report])
    .split('\n').filter(Boolean).reverse();
  // Date filters above only bound the commit walk. The authoritative clock
  // is the collector's generatedAt. Allow two hours for a final in-flight run.
  const baseline=git(['rev-list','--first-parent','--max-count=1','--before='+epoch(start-1),sha,'--',state]);
  const missing={reports:0,state:0,feedback:0,feed:0};
  function load(rev,file,kind) {
    if (!rev) return null;
    try {
      return JSON.parse(git(['cat-file','blob',rev+':'+file],v['allow-fetch']));
    } catch { missing[kind]++; return null; }
  }
  let latest=null;
  function* reports(){
    for(const commit of history.slice(0,maxRuns)) {
      const row=load(commit,report,'reports');
      const at=instant(row?.generatedAt);
      if (at>=start && at<end && at<=now && instant(row.finishedAt)<=now && (!latest || latest.at<at))
        latest={at,commit};
      yield row;
    }
  }
  // Read only two state snapshots, not the multi-MiB state of every hourly
  // run. Read retained receipts and the live feed once, tied to the same SHA.
  const inputs={start,asOf:now,reports:reports(),
    before:load(baseline,state,'state'),
    after:()=>latest?load(latest.commit,state,'state'):null,
    feedback:load(sha,'docs/deal-review-feedback.json','feedback'),feed:load(sha,'docs/deals.json','feed'),
    historyLimited:history.length>maxRuns || git(['rev-parse','--is-shallow-repository'])==='true'};
  const result=instagramWeek(inputs);
  result.evidence.missingFiles=missing;
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(reportInstagramWeek(process.argv.slice(2)),null,2));
  } catch {
    console.error('Kein belastbarer Abruf. Lokales Git-Repository, Ref und --start mit ISO-Zeit und Zeitzone prüfen.');
    process.exitCode=1;
  }
}
