import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {coverageSnapshot} from './vienna-coverage-snapshot.mjs';
import {isWorkflowPreflightSource} from './workflow-preflight-source.mjs';

const registry='reviews/vienna-coverage-registry.json';
const report='docs/vienna-coverage-report.json';
const generatedFiles=new Set([registry,report,'reviews/vienna-merchant-directory.json',
  'reviews/vienna-merchant-website-state.json','reviews/vienna-merchant-discovery-report.json',
  'reviews/vienna-merchant-offer-state.json','docs/deals-pending-vienna-websites.json',
  'docs/vienna-discovery-accounts.json','source-state/vienna-search-checks.json']);
const ref=s=>typeof s==='string' && /^[a-f0-9]{40}$/.test(s);
const verified=new Set();

// Only for the Firecrawl checkpoints and the isolated Instagram media worker.
// The registry is not an extraction input. Require a reproducible update from
// the merchant writer anyway. Never execute code from a fetched revision.
export function generatedRegistry({root,base,head,mediaReview=false}) {
  if(!ref(base)||!ref(head)||base===head)return false;
  try {
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:20000,
      stdio:['ignore','pipe','pipe'],maxBuffer:80*1024*1024,env:{...process.env,
        GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
    if(git('rev-parse','HEAD').trim()!==base)return false;
    git('merge-base','--is-ancestor',base,head);
    const range=base+'..'+head;
    if(git('rev-list','--merges','--max-count=1',range))return false;
    const changed=(a,b)=>git('diff','--no-renames','--name-only','-z',a,b,'--').split('\0').filter(Boolean);
    const protectedFile=f=>(f!==registry&&isWorkflowPreflightSource(f))
      || f==='docs/deal-moderation.json'||f==='docs/instagram-watchlist.json';
    const files=changed(base,head);
    if(!files.includes(registry)||files.some(protectedFile))return false;
    const commits=git('log','--format=%H',range,'--',registry).trim().split('\n');
    if(!commits.every(ref))return false;
    for(const commit of commits) {
      if(changed(base,commit).some(protectedFile))return false;
      const key=JSON.stringify([root,base,commit,mediaReview]);
      if(verified.has(key))continue;
      const published=changed(commit+'^',commit);
      if(!published.includes(report)||published.some(f=>!generatedFiles.has(f))
          ||git('show','-s','--format=%s',commit).trim()!=='Refresh Vienna merchant discovery')return false;
      const raw=(file,revision=commit)=>{
        const entry=git('ls-tree','-z',revision,'--',file);
        if(!/^100644 blob [a-f0-9]{40}\t/.test(entry) || !entry.endsWith('\t'+file+'\0'))throw Error('Missing input');
        return git('cat-file','blob',revision+':'+file);
      };
      const read=file=>JSON.parse(raw(file));
      const receipt=read(report),now=new Date(receipt.generatedAt);
      if(now.toISOString()!==receipt.generatedAt)return false;
      const matches=next=>JSON.stringify(next.registry)+'\n'===raw(registry)
        && Object.keys(next.report).every(k=>isDeepStrictEqual(next.report[k],receipt[k]));
      if(!matches(coverageSnapshot(read,now))) {
        // Central can refresh the pair while the merchant writer builds its
        // output. Try only the immediately preceding pair, on one parent,
        // and still require an exact registry and complete report replay.
        if(!mediaReview)return false;
        const pair=['docs/instagram-merchant-registry.json','docs/instagram-graph-post-evidence.json'];
        const dispatch=git('log','-1','--format=%H',base+'..'+commit,'--',...pair).trim();
        if(!ref(dispatch) || !/^Central deal dispatch 20\d\d-\d\d-\d\dT\d\d:\d\dZ$/.test(
          git('show','-s','--format=%s',dispatch).trim()))return false;
        const prior=file=>pair.includes(file)?JSON.parse(raw(file,dispatch+'^')):read(file);
        if(!matches(coverageSnapshot(prior,now)))return false;
      }
      verified.add(key);
    }
    return true;
  } catch {
    return false;
  }
}
