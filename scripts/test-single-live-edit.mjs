import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
test('single edit preserves newer prices, removal decisions and unrelated edit history',t=>{
  const root=mkdtempSync(join(tmpdir(),'edit-scope-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const feed=join(root,'feed.json'), edits=join(root,'edits.json'), moderation=join(root,'moderation.json');
  const current={id:'independent',title:'30 % auf ausgewählte Produkte'};
  const write=(file,obj)=>writeFileSync(file,JSON.stringify(obj));
  const read=file=>JSON.parse(readFileSync(file));
  write(feed,{deals:[current,{id:'edit-me',title:'Aktion'},{id:'hidden',title:'Removed'}]});
  write(edits,{version:1,edits:[{dealId:current.id,title:'Bis zu 40 %'},{dealId:'hidden',hidden:true,manualRemovalApproved:true}]});
  write(moderation,{version:1,removed:[]});
  const env={...process.env,LIVE_DEAL_EDIT_PAYLOAD:JSON.stringify({dealId:'edit-me',title:'Neuer Titel'}),
    LIVE_DEAL_MANUAL_ACTION:'1',LIVE_DEAL_REMOVALS_ENABLED:'1',LIVE_DEALS_PATH:feed,
    LIVE_DEAL_EDITS_PATH:edits,LIVE_DEAL_EDIT_REPORT_PATH:join(root,'report.json'),DEAL_MODERATION_PATH:moderation};
  for(let i=0;i<2;i++){
    execFileSync(process.execPath,['scripts/apply-live-deal-edit.mjs'],{env});
    const rows=read(feed).deals;
    assert.equal(rows.length,2);
    assert.deepEqual(rows.find(d=>d.id===current.id),current);
    assert.equal(rows.find(d=>d.id==='edit-me').title,'Neuer Titel');
    assert.equal(read(edits).edits.find(e=>e.dealId===current.id).title,'Bis zu 40 %');
  }
});
