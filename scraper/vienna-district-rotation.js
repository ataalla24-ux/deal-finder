// Scheduling and aggregate evidence only. A shared site cannot stand in for
// multiple districts. No new URL, location proof or clearance is created here.
import {districtSiteIndex,districtWebsiteEvidence} from './vienna-district-evidence.js';
const codes=Array.from({length:23},(_,i)=>i+1);
const zeros=()=>Array(24).fill(0);

// One more strong live deal always outweighs any tie-break from other
// offers. With equally many strong deals, prefer fewer remaining options.
export function districtSupply({active,strong}) {
  return strong.map((n,d)=>n+active[d]/(1+active[d]));
}

export function districtWebsites(directory,state,now,asOf=now) {
  const sites=districtSiteIndex(directory);
  const evidence=districtWebsiteEvidence(directory,state,now,asOf,sites);
  const attempts=evidence.map(rows=>rows.length);
  const reads=evidence.map(rows=>rows.filter(r=>r.status==='ok').length);
  return {district:url=>sites.get(url)||0,attempts,reads,evidence};
}

// First cover each district. For the remaining positions, compare the cost
// of one more turn: a district with zero offers gets twice the share of one
// with three. Bound the ratio at 3:1. Keep unknown sites in the rotation.
export function districtOrder(rows,identify,counts,offset,reads=zeros(),attempts=zeros()) {
  const used=zeros();
  const weights=(counts||zeros()).map(n=>Math.sqrt(1+Math.min(8,n)));
  weights[0]=weights.slice(1).reduce((a,b)=>a+b,0)/23;
  return rows.map((row,index)=>{
    const d=identify(row), n=used[d]++;
    const first=Boolean(d && !reads[d] && !n);
    return {row,index,first,tries:first?attempts[d]:0,
      score:(1+reads[d]+n)*weights[d],tie:(d+offset)%24};
  }).sort((a,b)=>Number(b.first)-Number(a.first) || a.tries-b.tries ||
    a.score-b.score || a.tie-b.tie || a.index-b.index);
}

// Expose counts in public ledgers. The separate, local audit can attach
// the exact source list without publishing hosts, handles or post text.
export function districtReport(web,active,accounts,strong) {
  const rows=codes.map(d=>{
    const sites=web.evidence[d], profiles=accounts?.[d]||[];
    const complete=profiles.filter(r=>r.status==='ok');
    const all=[...sites,...profiles];
    const count=status=>all.filter(r=>r.status===status).length;
    return {district:d,activeDeals:active?.[d]??null,strongDeals:strong?.[d]??null,
      websiteChecks:sites.length,readableWebsites:web.reads[d],
      sitesWithCandidates:sites.filter(r=>r.status==='ok' && r.candidates>0).length,
      sitesWithoutCandidates:sites.filter(r=>r.status==='ok' && r.candidates===0).length,
      completedAccounts:complete.length,accountsWithoutPosts:complete.filter(r=>r.posts===0).length,
      blocked:count('blocked'),failed:count('failed'),incomplete:count('incomplete')};
  });
  const missing=rows.filter(r=>!r.readableWebsites && !r.completedAccounts).map(r=>r.district);
  return {covered:23-missing.length,missing,rows};
}

export function districtSummary(coverage,webOnly=false) {
  const report=['## Wien · '+coverage.day+' · '+coverage.covered+'/23 Bezirke mit belegtem Abruf',
    webOnly?'Nur Händler-Websites.':'Händler-Websites und vollständig geprüfte Instagram-Profile.',
    'Je Quelle zählt der letzte belegte Stand. Ein Kandidat ist kein veröffentlichter Deal. Posts sind noch keine Deal-Prüfung.'];
  if(coverage.missing.length) report.push('Ein belegter Abruf fehlt noch in Bezirk '+coverage.missing.join(', ')+'.');
  report.push('','| Bezirk | Stark im Feed | Websites OK | Mit Kandidat | Ohne Kandidat | Profile OK | Ohne Posts | Blockiert | Fehler | Unvollständig |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for(const r of coverage.rows) report.push('| '+[r.district,r.strongDeals??'–',r.readableWebsites,
    r.sitesWithCandidates,r.sitesWithoutCandidates,webOnly?'–':r.completedAccounts,webOnly?'–':r.accountsWithoutPosts,
    r.blocked,r.failed,r.incomplete].join(' | ')+' |');
  return report.join('\n')+'\n';
}
