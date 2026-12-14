import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readVenueData, reserveVenues, paths, clockDay } from '../scraper/vienna-search-plan.js';

// All three schedules share one committed list per Vienna date. No optional
// provider work unless our own non-replacing commit succeeded before I/O.
const role=process.argv[2];
const now=new Date(), nonce=randomUUID();
const data=readVenueData(f=>JSON.parse(fs.readFileSync(f,'utf8')));
const next=reserveVenues(data,now,role,nonce);
if(!next){
  console.log('Daily list already reserved for this role');
} else {
  if(process.env.GITHUB_ACTIONS!=='true' || process.env.GITHUB_REF!=='refs/heads/main'
    || !process.env.GITHUB_OUTPUT || !['schedule','workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME))
    throw Error('A scheduled main checkout is required');
  const dir=fs.mkdtempSync(path.join(tmpdir(),'vienna-checkpoint-'));
  const output=path.join(dir,'output');
  try {
    fs.writeFileSync(paths.plan,JSON.stringify(next)+'\n');
    execFileSync(process.execPath,['scripts/commit-generated.mjs','--message','Reserve Vienna venue list '+next.day+' [skip ci]','--files',paths.plan],
      {env:{...process.env,GITHUB_OUTPUT:output},stdio:'inherit'});
    if(!/^published_commit=[a-f0-9]{40}$/m.test(fs.readFileSync(output,'utf8')) || clockDay(new Date())!==next.day)
      throw Error('No current reservation receipt');
    fs.appendFileSync(process.env.GITHUB_OUTPUT,'owner='+nonce+'\n');
    console.log('Reserved '+next.items.length+' locations for '+next.day);
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
