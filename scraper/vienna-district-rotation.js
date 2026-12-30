// Scheduling and aggregate evidence only. A shared site cannot stand in for
// multiple districts. No new URL, location proof or clearance is created here.
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const codes=Array.from({length:23},(_,i)=>i+1);
const zeros=()=>Array(24).fill(0);

export function districtWebsites(directory,state,now,asOf=now) {
  const sites=new Map(), today=calendar.format(now);
  for(const row of directory.merchants) {
    const url=row.website, d=row.rotationDistrict;
    if(!url) continue;
    const valid=Number.isInteger(d) && d>=1 && d<=23;
    const name=String(row.name||'').trim().toLowerCase();
    const previous=sites.get(url);
    sites.set(url,{name,district:valid && name &&
      (!previous || previous.name===name && previous.district===d) ? d : 0});
  }
  const district=url=>sites.get(url)?.district||0;
  const attempts=zeros(), reads=zeros();
  for(const [url,{district:d}] of sites) {
    if(!d) continue;
    const row=state[url], at=Date.parse(row?.checkedAt);
    if(!(at<=+asOf) || calendar.format(at)!==today || !['ok','deferred'].includes(row.status)) continue;
    attempts[d]++;
    if(row.status==='ok') reads[d]++;
  }
  return {district,attempts,reads};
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

export function districtReport(web,counts,accounts=zeros()) {
  const rows=codes.map(d=>({district:d,activeDeals:counts?.[d]??null,
    websiteChecks:web.attempts[d],readableWebsites:web.reads[d],completedAccounts:accounts[d]}));
  const missing=rows.filter(r=>!r.readableWebsites && !r.completedAccounts).map(r=>r.district);
  return {covered:23-missing.length,missing,rows};
}
