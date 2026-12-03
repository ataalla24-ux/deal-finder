import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createPublicReader} from './fetch.mjs';
import {cityIndex,CATALOG,SITE_IDS,IKEA_WIEN_NORD} from './sources.mjs';
import {cityLinks,venueLinks,readCityOffer,readVenueOffer,readIkeaWienNord,screen,viennaDay} from './offers.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const files=['docs/deals.json','docs/deals-pending-all.json'];
let out;
for (let i=2;i<process.argv.length;i++){
  const arg=process.argv[i], val=process.argv[++i];
  if(arg==='--out'&&val)out=path.resolve(val);
  else if(arg==='--known'&&val)files.push(path.resolve(val));
  else throw Error('Usage: node experiments/vienna-official-deals-v2/run.mjs [--out /path/report.json] [--known /path/known.json]');
}
const known=[];
for(const f of files){
  const payload=JSON.parse(await fs.readFile(path.resolve(root,f),'utf8'));
  const rows=Array.isArray(payload)?payload:payload.deals;
  if(!Array.isArray(rows))throw Error('Missing known deals in '+path.basename(f));
  known.push(...rows);
}

const {read,metrics}=createPublicReader(), lanes=[];
const day=viennaDay();
const rotation=Math.floor(Date.parse(day)/86400000);
function rotate(a,n){if(!a.length)return []; const k=(rotation*n)%a.length;return [...a.slice(k),...a.slice(0,k)].slice(0,n);}
async function scan({lane,discover,parse,cap}){
  const errors=[], rows=[];
  const safeRead=async(url)=>{
    try{return await read(url);}
    catch(e){errors.push({url,reason:e.message});return '';}
  };
  const links=[...new Set(await discover(safeRead))].slice(0,cap);
  for(const url of links){
    const text=await safeRead(url);
    if(!text)continue;
    const result=parse(text,url);
    if(result)rows.push(result);
    else errors.push({url,reason:'offer-details-not-proven'});
  }
  lanes.push({lane,detailsChecked:links.length,sourceBacked:rows.length,errors});
  return rows;
}
const city = await scan({lane:'stadt-wien',cap:12,parse:readCityOffer,discover:async readPage=>{
  const out=[];
  for(const page of [1,2+(rotation%5)]){
    const url=cityIndex(page), html=await readPage(url);
    if(html)out.push(...cityLinks(html,url));
  }
  return [...new Set(out)];
}});
const venue = await scan({lane:'donau-zentrum',cap:8,parse:readVenueOffer,discover:async readPage=>{
  const html=await readPage(CATALOG), out=[];
  if(html){
    out.push(...venueLinks(html,CATALOG,'offer').map(x=>x.href));
    for(const shop of rotate(venueLinks(html,CATALOG,'venue'),5)){
      const page=await readPage(shop.href);
      if(page)out.push(...venueLinks(page,shop.href,'offer').map(x=>x.href));
    }
  }
  return [...out,...SITE_IDS];
}});
const merchant = await scan({lane:'haendler-direkt',cap:1,parse:readIkeaWienNord,discover:async()=>[IKEA_WIEN_NORD]});
const output={schemaVersion:1,mode:'review-only',generatedAt:new Date().toISOString(),viennaDate:day,
  comparedKnownRows:known.length,comparison:'Repository feed and pending snapshot; private queue not queried',
  lanes,metrics,...screen([...city,...venue,...merchant],known)};
const content=JSON.stringify(output,null,2)+'\n';
if(out) await fs.writeFile(out,content,{flag:'wx'});
console.log(content);
