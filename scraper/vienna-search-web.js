import fs from 'node:fs';
import { searchViennaIndex } from './firecrawl-search-utils.js';
import { admitted, clockDay, paths, readVenueData, recent, searchTerm, venueWebGroups, venueWebLeads } from './vienna-search-plan.js';

export function webRotation({owner,now,read=f=>JSON.parse(fs.readFileSync(f)),save=(f,v)=>fs.writeFileSync(f,JSON.stringify(v)+'\n')}) {
  if (!owner) return new Map();
  const data=readVenueData(read);
  const groups=venueWebGroups(admitted(data,now,'web',owner));
  const entries=Object.fromEntries(Object.entries(data.web.entries).filter(([,v])=>recent(v?.at,now,365)));
  const slots=new Map();
  for(const [index,venues] of groups.entries()){
    const slot=6+index;
    slots.set(slot,async (client,at=new Date())=>{
      if(!slots.delete(slot)||clockDay(at)!==data.plan.day)throw Error('Vienna search slot unavailable');
      let hits,failed=false;
      try {
        const focus=['',' (Kontakt OR Impressum)',' (Instagram OR Speisekarte)',
          ' (Kontakt OR site:firmen.wko.at OR site:herold.at)'][index];
        hits=await searchViennaIndex(client,'('+venues.map(searchTerm).join(' OR ')+')'+focus);
      } catch {
        failed=true;
      }
      let leads=0;
      for(const venue of venues){
        const row=failed?{at:at.toISOString(),status:'failed',urls:[],profiles:[],directories:[]}
          :venueWebLeads(venue,hits,at);
        entries[venue.key]=row;
        leads+=Number(row.urls.length>0 || row.profiles.length>0);
      }
      save(paths.web,{version:1,day:data.plan.day,entries});
      if(failed)throw Error('Vienna search unavailable');
      return {locations:venues.length,leads};
    });
  }
  return slots;
}
