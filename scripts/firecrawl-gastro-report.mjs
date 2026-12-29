// Local summaries only. No clients, requests, raw index rows or writes.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chooseGastroFallbacks, wasTargetedFallback } from '../scraper/firecrawl-gastro-yield.js';

const inWindow = (run, from, to) => Date.parse(run.startedAt) > +from && Date.parse(run.startedAt) <= +to;
const stats = run => run.diagnostics?.sourceStats ?? [];
const counts = items => Object.fromEntries([...new Set(items)].sort().map(key => [key,items.filter(k=>k===key).length]));
const sum = (rows, key) => rows.reduce((n,row) => n + (row[key] ?? 0), 0);

export function replayFallbacks(runs, peers, from, to) {
  const prior = runs.filter(r=>Date.parse(r.startedAt) <= +from);
  const old = [], rotated = [];
  let opportunities = 0;
  for (const run of runs.filter(r=>inWindow(r,from,to)).sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt))) {
    const attempts = stats(run).filter(wasTargetedFallback);
    // Replay only historical seats actually spent. Never infer fresh discoveries
    // or an agent's counterfactual outcome from the regular index request.
    if (!attempts.length) continue;
    opportunities++;
    old.push(...attempts.map(s=>s.id));
    const input = stats(run).map(s => wasTargetedFallback(s)
      ? {id:s.id, kind:s.kind, url:s.url, status:'search-empty', searchCandidates:0, searchError:s.searchError}
      : s);
    const picks = chooseGastroFallbacks(input, new Date(run.startedAt), Math.min(1,attempts.length), prior, peers);
    rotated.push(...picks.map(s=>s.id));
    prior.push({startedAt:run.startedAt,diagnostics:{sourceStats:picks.map(s=>({...s, fallbackAttempted:true}))}});
  }
  return {runsWithFallback:opportunities, previousAttempts:old.length, simulatedAttempts:rotated.length,
    previousByTarget:counts(old), simulatedByTarget:counts(rotated)};
}

export function summarize(runs, from, to) {
  const window = runs.filter(r=>inWindow(r,from,to));
  const measured = window.filter(r=>r.diagnostics?.gastroYield?.schemaVersion === 1);
  const entries = measured.map(r=>r.diagnostics.gastroYield);
  const metrics = ['successfulIndexes','indexRows','validUrls','concreteUrls','searchCandidates',
    'freshNormalized','freshVerified','newVerified','newVerifiedPairs'];
  const grouped = new Map();
  for (const run of measured) {
    for (const stat of stats(run)) {
      if (!Number.isInteger(stat.indexRows)) continue;
      const key = JSON.stringify([stat.url,stat.searchVariant ?? 'standard']);
      if (!grouped.has(key)) grouped.set(key,[]);
      grouped.get(key).push(stat);
    }
  }
  return {storedRuns:window.length, measuredRuns:measured.length,
    measuredTotals:entries.length ? Object.fromEntries(metrics.map(k=>[k,sum(entries,k)])) : null,
    byTarget:[...grouped.values()].map(items=>({
      target:items[0].url, searchVariant:items[0].searchVariant ?? 'standard', attempts:items.length, ...Object.fromEntries(metrics.slice(1).map(k=>[k,sum(items,k)])),
      targetedFallbacks:items.filter(wasTargetedFallback).length, agentNewVerified:sum(items,'agentNewVerified'),
      indexNewVerified:sum(items,'indexNewVerified'), indexNewVerifiedPairs:sum(items,'indexNewVerifiedPairs')
    }))};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = name => JSON.parse(readFileSync('docs/' + name + '.json','utf8'));
  const load = source => read('deal-pipeline-runs-' + source).runs;
  const four = load('firecrawl4'), five = load('firecrawl5');
  const to = new Date(process.argv[2] || four[0].startedAt);
  const from = new Date(+to - 30 * 86400000);
  const receipts = read('vienna-coverage-funnel').receiptCohorts;
  const window = receipts.windows.find(x=>x.days===30);
  console.log(JSON.stringify({
    from:from.toISOString(), to:to.toISOString(),
    gastro2:summarize(load('gastro2'),from,to), firecrawl4:summarize(four,from,to),
    simulation:replayFallbacks(four,five,from,to),
    // Keep independently observed publication receipts in their own time window.
    latestReceiptCohort:window ? {from:window.from,to:window.to,lastPublicCheck:receipts.lastPublicCheck,
      sources:window.sources.filter(s=>/^Firecrawl Gastro #[24](?: Search)?$/.test(s.source))} : null,
  },null,2));
}
