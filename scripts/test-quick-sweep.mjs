import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {archiveCut,archiveCommit,archiveGuard,archiveToken,needsSettlement} from '../scraper/discovery-archive.js';
import {discoveryStateFiles,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {collect,detail} from './quick-sweep-20261228.mjs';
const secret='b3'.repeat(32),v='41'.repeat(32),source='meta-instagram';
const item={caption:'Nur am Wochenende gibt es in Wien 1+1 Pizza gratis!',timestamp:archiveCut};
const entry=(key,extra={})=>({key,version:v,item,reason:'pending',firstSeenAt:archiveCut,...extra});

test('one inventory pass binds every exact revision including unchanged receipts, with no raw export or storage mutation',t=>{
  const root=mkdtempSync(path.join(tmpdir(),'quick-look-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const queue=[entry('single'),entry('receipt'),entry('old',{reason:'age-window-unreviewed'}),
    entry('blocked',{parked:true}),entry('new',{firstSeenAt:'2026-12-28T18:20:00.001Z'}),
    entry('missing',{item:{id:'22'}}),entry('handoff',{reason:'candidate-handoff-pending'})];
  const state={version:1,source,queue,outbox:[entry('approved')],receiptPending:[discoveryReceiptKey('receipt',v)]};
  const options={root,key:secret};
  saveDiscoveryState(source,state,options);
  const proof=()=>discoveryStateFiles(source,options).map(p=>readFileSync(path.resolve(root,p)));
  const before=proof();
  const {bytes,audit}=collect({root,secret});
  const match=archiveGuard(bytes,audit.hash);
  assert.equal(audit.total.scanned,4);
  assert.equal(audit.total.strong,3);
  assert.equal(audit.total.benefit,3);
  assert.equal(audit.total.protected,2);
  assert.equal(audit.total.recent,1);
  assert.equal(audit.total.unclear,1);
  assert.equal(audit.total.archived,2);
  assert.equal(match(source,'single',v,secret),true);
  for (const key of ['new','old','blocked','approved'])assert.equal(match(source,key,v,secret),false);
  assert.equal(match(source,'single','12'.repeat(32),secret),false);
  assert.equal(match('other','single',v,secret),false);
  assert.equal(match(source,'single',v,'e8'.repeat(32)),false);
  assert.equal(JSON.stringify({bytes,audit}).includes('Pizza'),false);
  assert.equal(bytes.includes('single'),false);
  assert.throws(()=>archiveGuard(bytes+' ',audit.hash));
  assert.deepEqual(collect({root,secret}),{bytes,audit});
  assert.deepEqual(proof(),before);
});
test('a tampered, empty, unsorted or wrong snapshot index never archives rows',()=>{
  const tag=archiveToken(source,'one',v,secret);
  for(const delta of [{version:5},{cut:'yesterday'},{snapshot:'wrong'},{tags:[tag,tag]},{tags:[]},{tags:['x']}]){
    const bytes=JSON.stringify({version:1,cut:archiveCut,snapshot:archiveCommit,tags:[tag],...delta});
    assert.throws(()=>archiveGuard(bytes,createHash('sha256').update(bytes).digest('hex')));
  }
  assert.throws(()=>archiveToken(source,'',v,secret));
  assert.throws(()=>archiveToken(source,'x',v,''));
  for(const fields of [{model:{status:'uncertain'}},{model:{status:'submitted'}},{deal:{}},{revisedCandidate:{}},
    {retainedCandidate:{}},{reason:'model-receipt-pending'},{reason:'candidate-handoff-pending'}])
    assert.equal(needsSettlement(fields),true);
});
test('second read isolates product, city, dates, fees and misleading free claims',()=>{
  const r={item:{timestamp:'2026-12-01T10:00:00Z'}};
  assert.equal(detail('Gratis Kaffee zur Eröffnung in Wien',r),'benefit');
  assert.equal(detail('1+1 Pizza zum Mitnehmen in Wien',r),'benefit');
  for(const text of ['Gratis Kaffee in Wien bis 24.12.2026','In Wien ist nur heute der Kaffee gratis.',
    'Gewinnspiel – gratis Kaffee in Wien','Wien Bistro Pizza, gratis WLAN','Wien Pizza 100% bio',
    'Gratis Lieferung für deine Pizza in Wien','Neue Filiale, gratis Kaffee in Linz'])assert.notEqual(detail(text,r),'benefit');
});
