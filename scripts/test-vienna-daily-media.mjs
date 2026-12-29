import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {openPageIntake} from '../scraper/discovery-page-work.js';
import {archiveViennaPages,saveDiscoveryState,loadDiscoveryState} from '../scraper/discovery-work-state.js';
import {reviewViennaMedia,mediaPagePriorities,localMediaText} from '../scraper/vienna-daily-media.js';

const key=randomBytes(32).toString('hex');
const now=new Date('2026-12-29T11:00:00Z');
const hash=v=>createHash('sha256').update(v).digest('hex');
const home='https://wiener-kaffee.example/';
const img=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=','base64');
const data='<img alt="Aktion" src="data:image/png;base64,'+img.toString('base64')+'">';
const pdf=Buffer.from('%PDF-1.6\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
function fixture(body=data,{url=home,finalUrl=url,type='text/html',mixed=false}={}){
  const work=collectorState('vienna-websites',null,{now});
  const intake=openPageIntake('vienna-websites',{work});
  const row=intake.capture('page:'+url,body,{url,finalUrl,kind:'homepage',type,html:hash(body),owner:hash('owner')});
  const incomplete='media-or-evidence-missing';
  if(mixed)intake.parsed(row,[{id:'unchanged',title:'Prior'}],{incomplete});
  else work.defer(row,incomplete);
  work.checkpoint();
  return work.store;
}

test('encrypted bytes are checked, repeated pixels are read once and no text enters the public summary',t=>{
  const root=mkdtempSync(join(tmpdir(),'vienna-media-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=fixture(data+data);
  archiveViennaPages(state.queue,{root,key});
  saveDiscoveryState('vienna-websites',state,{root,key});
  const saved=loadDiscoveryState('vienna-websites',{root,key}), before=structuredClone(saved);
  let calls=0;
  const inspect=(bytes,type)=>{
    assert.deepEqual(bytes,img);assert.equal(type,'image/png');calls++;return 'Gratis Kaffee in Wien';
  };
  const options={root,key,inspect};
  const {summary}=reviewViennaMedia(saved,options);
  assert.equal(summary.images,1);assert.equal(summary.signals,1);assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(summary),/Kaffee|example|https|base64/);
  assert.deepEqual(saved,before);
  reviewViennaMedia(saved,{...options,attach:true});
  assert.equal(saved.queue[0].mediaInspection.assets[0].hint,'Gratis Kaffee in Wien');
  saveDiscoveryState('vienna-websites',saved,{root,key});
  const again=loadDiscoveryState('vienna-websites',{root,key});
  assert.equal(reviewViennaMedia(again,options).summary.reused,1);
  assert.equal(calls,2);
  delete again.queue[0].mediaInspection;
  assert.deepEqual(again,before);
});
test('tampering, wrong URL and parked versions never reach a reader',()=>{
  let reads=0;
  for(const change of [r=>r.version='f'.repeat(64),r=>r.item.content='bad',
    r=>r.item.owner='e'.repeat(64),r=>r.parked=true,r=>r.reason='policy-deferred',r=>r.model={}]) {
    const s=fixture();change(s.queue[0]);
    const {summary}=reviewViennaMedia(s,{key,inspect:()=>{reads++;}});
    assert.equal(summary.checked,0);
  }
  for(const s of [fixture(data,{finalUrl:home+'other'}),fixture(data,{url:'https://westfield.com/aktionen'})]){
    assert.equal(reviewViennaMedia(s,{key}).summary.checked,0);
  }
  assert.equal(reads,0);
});
test('mixed pages inspect only unresolved leaves and retain exact original approval inputs',()=>{
  const state=fixture(data,{mixed:true}),copy=structuredClone(state);
  const {summary}=reviewViennaMedia(state,{key,attach:true,inspect:()=> '1+1 Pizza'});
  assert.equal(summary.signals,1);
  const mixed=state.queue.find(x=>x.key.endsWith('#unresolved'));
  assert.ok(mixed.mediaInspection);
  delete mixed.mediaInspection;assert.deepEqual(state,copy);
  mixed.item.pageVersion='0'.repeat(64);
  assert.equal(reviewViennaMedia(state,{key}).summary.checked,0);
});
test('only independent same-origin HTML offer priorities, never query links, forbidden binaries or third parties',()=>{
  const html='<a href="/aktionen">Angebote</a><a href="/lunch.pdf">Aktion</a>'+
    '<a href="/login">Gratis</a><a href="/coupon?token=x">Aktion</a><a href="https://other.example/">Special</a>'+
    '<a rel="nofollow" href="/sparen">Special</a><a href="/plain">Hallo</a>';
  const s=fixture(html);
  assert.equal(reviewViennaMedia(s,{key,attach:true}).summary.linkedPages,1);
  assert.deepEqual([...mediaPagePriorities(s,now)],[hash(home+'aktionen')]);
  assert.equal(mediaPagePriorities(s,new Date(+now+72*3600000)).size,0);
  s.queue[0].version='b'.repeat(64);
  assert.equal(mediaPagePriorities(s,now).size,0);
  for(const prefix of ['<meta name="robots" content="nofollow">','<base href="https://other.example/">','Access denied']){
    assert.equal(reviewViennaMedia(fixture(prefix+html),{key}).summary.linkedPages,0);
  }
});
test('PDF text is only a private line hint and unsafe content is never interpreted',()=>{
  for(const state of [fixture(pdf,{type:'application/pdf'}),fixture('<a href="data:application/pdf;base64,'+pdf.toString('base64')+'">Aktion</a>')]){
    const {summary}=reviewViennaMedia(state,{key,attach:true,inspect:()=> 'Brand\n20 % auf Pizza\nFremdes Angebot'});
    assert.equal(summary.pdfs,1);assert.equal(summary.signals,1);
    assert.equal(state.queue[0].mediaInspection.assets[0].hint,'20 % auf Pizza');
    assert.equal(state.queue[0].reason,'media-or-evidence-missing');
    assert.deepEqual(state.outbox,[]);
  }
  for(const bytes of [img,Buffer.from(pdf.toString().replace('/Catalog','/JavaScript')),pdf.subarray(0,-7)]){
    const s=fixture(bytes,{type:'application/pdf'});
    assert.equal(reviewViennaMedia(s,{key}).summary.invalid,1);
  }
});
test('no OCR verdict on tool failure, challenge text, an invalid file or an expired sandbox deadline',()=>{
  for(const inspect of [()=>null,()=>{throw Error('offline');}]){
    const state=fixture();
    const r=reviewViennaMedia(state,{key,attach:true,inspect});
    assert.equal(r.summary.toolDeferred,1);
    assert.deepEqual(state.queue[0].mediaInspection.assets,[]);
    assert.equal(reviewViennaMedia(state,{key,inspect:()=> 'Gratis Kaffee'}).summary.signals,1);
  }
  assert.equal(reviewViennaMedia(fixture('CAPTCHA'+data),{key}).summary.held,1);
  assert.equal(localMediaText(img,'image/png',0),null);
  assert.equal(localMediaText(pdf,'application/pdf',0),null);
  assert.equal(localMediaText(img,'text/html',performance.now()+1000),null);
});

test('existing public page queue gains a tie breaker only within the original gates and single-host limit',async()=>{
  const {dailyPlan}=await import('../scraper/vienna-daily-plan.js');
  const merchant={website:home,id:'node/3',name:'Wiener Kaffee',postcode:'1010',sourceUrl:'https://www.openstreetmap.org/node/3',
    observedAt:now.toISOString(),kind:'restaurant'};
  const state=fixture('<a href="/specials">Aktion</a><a href="/coupon.pdf">Coupons</a><a href="/gratis">Gratis</a>');
  const {summary}=reviewViennaMedia(state,{key,attach:true});
  assert.equal(summary.externalRefs,1);
  const pages=mediaPagePriorities(state,now);
  const urls=['aktionen','angebote','specials'].map(p=>home+p);
  const data={offerUrls:urls,status:'ok',policyVersion:2,checkedAt:new Date(+now-3600000).toISOString()};
  const plan=(mediaPages,confirmed=()=>true)=>dailyPlan({ledger:{version:1,websites:{},offers:{}},directory:{merchants:[merchant]},
    homepageMerchants:new Map([[home,merchant]]),state:{[home]:data},offerState:{},now,sources:[],powerReport:{},
    inputs:{mediaPages},research:{allowed:()=>true},confirmed}).tasks.map(t=>t.url);
  assert.deepEqual(plan(undefined),[urls[0]]);
  assert.deepEqual(plan(pages),[urls[2]]);
  assert.deepEqual(plan(pages,url=>url!==urls[2]),[urls[0]]);
  assert.deepEqual(plan(pages,()=>false),[]);
});

test('native text reader reports its real isolated capability, without any unsandboxed fallback',()=>{
  const text='BT /F1 14 Tf 50 720 Td (Gratis Kaffee) Tj ET\n';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+text.length+' >>\nstream\n'+text+'endstream'];
  let file='%PDF-1.4\n', index='xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((v,i)=>{
    index+=String(file.length).padStart(10,'0')+' 00000 n \n';
    file+=(i+1)+' 0 obj\n'+v+'\nendobj\n';
  });
  file+=index+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+file.length+'\n%%EOF\n';
  const value=localMediaText(Buffer.from(file),'application/pdf',performance.now()+4000);
  console.log('Isolated Vienna media PDF reader available:',value!==null);
  if(value!==null)assert.match(value,/Gratis Kaffee/);
  if(process.platform!=='linux')assert.equal(value,null);
});
