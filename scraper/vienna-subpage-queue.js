import {createHash} from 'node:crypto';
import {siteHost} from './centre-merchant-pages.js';

// The page receipts retain the actual URLs and evidence. This private queue
// holds only their age and type. Never dispatch directly from stored state.
const id=t=>createHash('sha256').update(JSON.stringify([
  t.merchant?.website || t.route?.from,t.url,t.sitemap?.root,t.linkPath?.via,t.linkPath?.through,t.linkPath?.sitemap
])).digest('hex').slice(0,32);
export function pageType(t) {
  if(t.sitemap) return 'xml';
  if(t.extraMenu) return 'menu';
  if(t.linkPath?.sitemap) return 'sitemap';
  if(t.linkPath?.through) return 'third';
  if(t.linkPath?.via) return 'second';
  return t.linkPath?'attributed':'offer';
}

export function fillSpare({candidates,tasks,used,cap,slot,ledger,rank,state,report}) {
  const prior=ledger.subpageQueue||{};
  const queue={}, counts={};
  const items=[];
  for(const task of candidates) {
    const k=id(task);
    if(queue[k]) continue;
    const since=prior[k]?.since;
    const kind=pageType(task);
    const start=Number.isSafeInteger(since) && since>=slot-24*14 && since<=slot?since:slot;
    queue[k]={since:start,kind};
    counts[kind]=(counts[kind]||0)+1;
    const {priority,at}=rank(task);
    const weight=task.extraMenu?38:task.sitemap?28:priority;
    const last=task.sitemap?Date.parse(task.checkedAt)||0:task.extraMenu?Date.parse(state[task.url]?.checkedAt)||0:at;
    // Keep established offers ahead of generic sources. Give waiting
    // addresses a turn even when fresh leads keep arriving.
    items.push({task,k,kind,weight:weight+Math.min(110,(slot-start)*5),last});
  }
  items.sort((a,b)=>b.weight-a.weight || a.last-b.last || a.task.url.localeCompare(b.task.url));
  const before=tasks.length;
  for(const {task} of items) {
    if(tasks.length>=cap) break;
    const host=siteHost(task.url);
    if(used.has(host)) continue;
    used.add(host);
    tasks.push(task);
  }
  report.queue={due:items.length,byType:counts,additional:tasks.length-before,
    selected:tasks.filter(t=>queue[id(t)]).length,unused:cap-tasks.length,attempted:0,successful:0};
  return queue;
}
export function completeQueue(out,completed) {
  const q=out.subpageQueue;
  if(!q || !out.report.queue) return;
  for(const task of completed) {
    const k=id(task);
    if(!q[k]) continue;
    const row=(task.sitemap?out.sitemaps:task.merchant?out.offers:out.websites)[task.url];
    out.report.queue.attempted++;
    if(row.status==='ok') out.report.queue.successful++;
    // Failure is covered by the normal retry deadline, never retried here.
    delete q[k];
  }
  out.report.queue.waiting=Object.keys(q).length;
}
