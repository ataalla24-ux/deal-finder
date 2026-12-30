import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {prepareOriginalPhoto} from './original-deal-photo.mjs';
import {photoSubjectHash} from './deal-photo-contract.mjs';
import {createOwnerPhotoReplacementDecision} from './owner-photo-replacements.mjs';

const repository = path.resolve(import.meta.dirname,'..');
const report = 'docs/meta-instagram-report.json', state = 'docs/meta-instagram-state.json';
const registry = 'docs/instagram-merchant-registry.json', evidence = 'docs/instagram-graph-post-evidence.json';
const scan = 'docs/meta-instagram-scan-state.json', pending = 'docs/deals-pending-meta-instagram.json';
const feed = 'docs/deals.json', receipt = '.discovery-work-local/meta-instagram.json';
const manifest = 'source-state/discovery-work/meta-instagram/manifest.json';
const metadata = [report,'docs/meta-instagram-auth-health.json','docs/meta-instagram-alert-state.json',state,registry];
const args = ['--message','Meta Instagram deals 2026-12-22T11:42Z','--files',...metadata];
const all = [...args,scan,pending,evidence];
const now = Date.parse('2026-12-22T11:15:00Z');
const at = offset => new Date(now+offset).toISOString();
const post = (key,offset=0,extra={}) => ({postKey:'instagram:'+key,verifiedAt:at(offset),
  sourcePublishedAt:at(-3600000),caption:key,...extra});
const graph = (offset,...posts) => ({source:'meta-instagram-graph-evidence',generatedAt:at(offset),totalPosts:posts.length,posts});

function write(root, file, value) {
  const target = path.join(root,file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)+'\n');
}

function fixture(t,initialFiles={}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'instagram-publisher-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const local = path.join(root,'local'), other = path.join(root,'other'), remote = path.join(root,'main.git');
  const output = path.join(root,'output');
  const offline = path.join(root,'offline.mjs');
  write(root,'offline.mjs','globalThis.fetch=()=>{throw Error("Offline fixture");};\n');
  const env = {
    PATH:process.env.PATH,HOME:root,TMPDIR:root,GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Offline',GIT_AUTHOR_EMAIL:'local@test.invalid',GIT_COMMITTER_NAME:'Offline',
    GIT_COMMITTER_EMAIL:'local@test.invalid',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:os.devNull,
    GITHUB_REF_NAME:'main',GITHUB_OUTPUT:output,SENTRY_DISABLED:'1',NODE_OPTIONS:'--import='+pathToFileURL(offline),
    INTAKE_PERSISTED:'true',CANDIDATES_VERIFIED:'true',
  };
  function git(cwd,...args) {
    const r=spawnSync('git',args,{cwd,env,encoding:'utf8',timeout:15000});
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim();
  }
  const main=()=>git(remote,'rev-parse','main');
  const read=file=>JSON.parse(git(remote,'show','main:'+file));
  function advance(files) {
    for(const [file,data] of Object.entries(files)) write(other,file,data);
    git(other,'add','.');
    git(other,'commit','-m','Concurrent writer');
    git(other,'push','origin','main');
    return main();
  }
  git(root,'init','--initial-branch=main','other');
  git(root,'init','--bare','--initial-branch=main','main.git');
  git(other,'remote','add','origin',remote);
  // Exercise the real publisher and its transitive safety checks.
  for(const name of ['scripts','scraper']) {
    fs.cpSync(path.join(repository,name),path.join(other,name),{recursive:true,
      filter:file=>fs.lstatSync(file).isDirectory() || (!path.basename(file).startsWith('test-') && /\.(?:[cm]?js|json)$/.test(file))});
  }
  write(other,'package.json',{type:'module'});
  write(other,'.gitignore','.discovery-work-local/\nnode_modules\n');
  write(other,'reviews/live-deal-integrity-policy.json',{version:1,enabled:true,confirmedExpirySweep:true,
    confirmedDuplicateRemoval:true,confirmedSourceConflictQuarantine:true,sourceBackedCorrections:true,expectedCheckIntervalMinutes:60});
  write(other,'reviews/automatic-maintenance-policy.json',{version:1,enabled:true,automaticExpiry:true,automaticLocalCopy:false,
    maxNewHidesPerRun:5,maxAiCandidatesPerRun:0});
  write(other,'docs/live-deal-edits.json',{edits:[]});
  write(other,'docs/deal-moderation.json',{blockedIds:[]});
  write(other,feed,{deals:[{id:'before',title:'Prior deal'}]});
  for(const file of [...metadata,scan])write(other,file,{version:1});
  write(other,state,{version:4,hashtagIds:{wien:'verified'},mediaBacklog:[]});
  write(other,'source-state/instagram-media-report.json',{version:1,status:'not-run'});
  write(other,pending,{deals:[]});
  write(other,evidence,graph(0,post('removed'),post('updated')));
  advance({...initialFiles,[manifest]:{source:'meta-instagram',digest:'a'.repeat(64)}});
  git(root,'clone','--depth','1','--branch','main',pathToFileURL(remote).href,'local');
  fs.symlinkSync(fs.realpathSync(path.join(repository,'node_modules')),path.join(local,'node_modules'),'dir');
  const base=git(local,'rev-parse','HEAD');
  const saved=advance({[manifest]:{source:'meta-instagram',digest:'b'.repeat(64)}});
  write(local,receipt,{head:saved,at:now});
  write(local,manifest,{source:'meta-instagram',digest:'b'.repeat(64)});
  write(local,report,{status:'ok',discoveryWork:{open:1}});
  write(local,state,{version:4,mediaHoldUntil:at(3600000)});
  write(local,registry,{version:2});
  write(local,scan,{version:2});
  write(local,pending,{deals:[{id:'candidate'}]});
  write(local,evidence,graph(1000,post('removed',1000),post('updated',1000),post('new',1000),
    post('localBlock',1000,{blockingReason:'offer-expired',graphAccepted:false}),
    post('remoteBlock',1000,{graphAccepted:true})));
  function run(argv=all,options={},script='scripts/commit-meta-instagram.mjs') {
    fs.writeFileSync(output,'');
    const r=spawnSync(process.execPath,[script,...argv],{cwd:local,encoding:'utf8',env:{...env,...options},timeout:60000});
    return {...r,log:r.stdout+r.stderr,receipt:fs.readFileSync(output,'utf8')};
  }
  return {local,other,remote,base,output,env,read,run,main,git,advance};
}

test('recalculates the due integrity audit on current main in a real shallow checkout without dropping Central evidence',t=>{
  const f=fixture(t);
  const latest={deals:[{id:'approved',title:'Newly approved'}]};
  const parent=f.advance({[feed]:latest,[registry]:{version:3},[evidence]:graph(2000,
    post('updated',2000,{blockingReason:'source-owner-mismatch'}),post('central',2000),
    post('localBlock',1000,{graphAccepted:true}),post('remoteBlock',1000,{blockingReason:'non-original-repost',graphAccepted:false}))});
  const stale=f.run(['--skip-conflicts',...all],{},'scripts/commit-generated.mjs');
  assert.equal(stale.status,1,stale.log);
  assert.match(stale.log,/Live integrity consistency failed: remote changed docs\/deals.json/);
  assert.equal(f.main(),parent);
  const result=f.run();
  assert.equal(result.status,0,result.log);
  assert.equal(result.receipt,'published_commit='+f.main()+'\npublished_parent='+parent+'\n');
  assert.equal(f.git(f.local,'rev-parse','HEAD'),f.base);
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
  assert.deepEqual(f.read(feed),latest);
  assert.deepEqual(f.read('reviews/live-deal-integrity-report.json').assessedIds,['approved']);
  assert.deepEqual(f.read(pending).deals,[{id:'candidate'}]);
  assert.equal(f.read(registry).version,3);
  assert.equal(f.read(scan).version,2);
  const posts=f.read(evidence).posts;
  assert.deepEqual(posts.map(p=>p.postKey).sort(),[
    'instagram:central','instagram:localBlock','instagram:new','instagram:remoteBlock','instagram:updated']);
  for (const [key,reason] of [['localBlock','offer-expired'],['remoteBlock','non-original-repost']]) {
    const row=posts.find(p=>p.postKey==='instagram:'+key);
    assert.equal(row.blockingReason,reason);
    assert.equal(row.graphAccepted,false);
  }
  assert.equal(posts.find(p=>p.postKey==='instagram:updated').blockingReason,'source-owner-mismatch');
  assert.equal(f.read(state).mediaHoldUntil,at(3600000));
});

const seoPath='scripts/generate-seo-deals-page.mjs', seoTest='scripts/test-seo-deals-page.mjs';
const producer={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',
  GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW:'Meta Instagram Deal Discovery'};
const ownerFile='reviews/owner-photo-replacements.json';
const ownerManifest=decisions=>JSON.stringify({version:1,decisions},null,2)+'\n';

// Reproduce 523e00f..2a73775..efc3730 with independent approved JPEGs,
// an unchanged prefix of decisions and unrelated edits between reviews.
async function photoFixture(t) {
  async function photo(id,color) {
    const deal={id,title:'Gratis Kaffee',brand:'Test Café',description:'Ein Kaffee gratis.',
      category:'kaffee',url:'https://merchant.example/coffee'};
    const bytes=await sharp({create:{width:1200,height:800,channels:3,background:color}}).jpeg().toBuffer();
    const prepared=await prepareOriginalPhoto(deal,{dealId:id,sourceURL:'https://merchant.example/coffee.jpg',
      rights:'merchant-permission',rightsEvidence:'offline test fixture',reviewedBy:'offline test',
      matchesOffer:true,showsActualProduct:true,cropChecked:true},bytes,new Date(at(-1000)));
    const {review}=prepared;
    const item={...deal,photoUrl:review.photoUrl,approvedDealImage:{version:1,status:'locked',
      photoUrl:review.photoUrl,sha256:review.sha256,assetKey:'coffee',kind:'merchant-photo',approvedAt:at(-1000)}};
    review.subjectHash=photoSubjectHash(item);
    const receipt='reviews/deal-photos/'+review.file+'.json', image='docs/assets/approved-deal-photos/'+review.file;
    return {item,receipt,image,files:{[receipt]:review,[image]:prepared.bytes}};
  }
  const first=await photo('prior-owner-review','#963f37'), a=await photo('silvesterpfad','#563a39'),
    b=await photo('arsenal','#374635'), prior=await photo(first.item.id,'#876210');
  const f=fixture(t,{[feed]:{deals:[first.item,a.item,b.item]},...first.files,...a.files,...b.files,...prior.files,
    [ownerFile]:ownerManifest([])});
  const decide=(before,after)=>createOwnerPhotoReplacementDecision({before:before.item,after:after.item,
    root:f.other,reason:'Explicit owner correction',reviewedBy:'offline fixture',reviewedAt:at(0)});
  const historical=decide(first,prior);
  const existing=[historical], deals=[prior.item,a.item,b.item];
  f.advance({[feed]:{deals},[ownerFile]:ownerManifest(existing)});
  async function replace(index,color,amend=()=>({})) {
    const from=[first,a,b][index], to=await photo(from.item.id,color);
    write(f.other,to.receipt,to.files[to.receipt]);
    existing.push(decide(from,to));
    deals[index]=to.item;
    f.advance({...to.files,[feed]:{deals},[ownerFile]:ownerManifest(existing),...amend(to,existing)});
    return to;
  }
  return {...f,deals,existing,replace};
}

test('owner photo appends preserve intervening deal changes and publish only verified Meta files',async t=>{
  const f=await photoFixture(t);
  await f.replace(1,'#752524');
  f.deals.push({id:'another-publisher',title:'Unrelated deal'});
  f.advance({[feed]:{deals:f.deals},[registry]:{version:7}});
  await f.replace(2,'#174254');
  const parent=f.main();
  for(const scope of [{GITHUB_WORKFLOW:'Central Deal Dispatch'},{GITHUB_REF:'refs/heads/feature'}]){
    const failed=f.run(all,{...producer,...scope});
    assert.equal(failed.status,1,failed.log);
    assert.match(failed.log,/publication inputs changed on main/);
    assert.equal(f.main(),parent);
  }
  const result=f.run(all,producer);
  assert.equal(result.status,0,result.log);
  assert.match(result.log,/Optional feed audit deferred/);
  assert.equal(result.receipt,'published_commit='+f.main()+'\npublished_parent='+parent+'\n');
  assert.deepEqual(f.read(feed).deals,f.deals);
  assert.deepEqual(f.read(ownerFile).decisions,f.existing);
  assert.equal(f.read(registry).version,7);
  assert.deepEqual(f.read(pending).deals,[{id:'candidate'}]);
  assert.ok(f.git(f.remote,'diff','--name-only',parent,'main').split('\n').every(file=>all.slice(3).includes(file)));
});

for(const [reason,amend] of [
  ['modified earlier decision',(_to,rows)=>({[ownerFile]:ownerManifest(rows.slice(1))})],
  ['tampered approval',(_to,rows)=>({[ownerFile]:ownerManifest([...rows.slice(0,-1),{...rows.at(-1),reason:'altered'}])})],
  ['changed review',to=>({[to.receipt]:{...to.files[to.receipt],reviewedBy:'different reviewer'}})],
  ['changed image',to=>({[to.image]:Buffer.from('bad image')})],
  ['missing deal',()=>({[feed]:{deals:[]}})],
  ['changed photo code',()=>({'scripts/original-deal-photo.mjs':'throw Error("must never load");'})],
  ['changed policy',()=>({'docs/instagram-watchlist.json':{version:2}})],
]) test('owner photo appends refuse '+reason,async t=>{
  const f=await photoFixture(t);
  await f.replace(1,'#752524',amend);
  const parent=f.main(),result=f.run(all,producer);
  assert.equal(result.status,1,result.log);
  assert.match(result.log,/publication inputs changed on main/);
  assert.equal(result.receipt,'');
  assert.equal(f.main(),parent);
});
// The six-line display case from c27cf01. Use a self-contained snapshot so
// the regression runs in shallow checkouts even after the guide is retired.
const displayCase=`  if (deal.id === 'meta-ig-17888338026528890' && deal.sourceUrl === 'https://www.instagram.com/reel/DhXTt53BAzu/'
      && deal.brand === '@blejmarkt' && deal.title === '10% Rabatt bei @blejmarkt' && deal.expiryDay === '2027-01-03'
      && ['-10 % auf alles', '-15 % auf Süßwaren', 'Buchengasse 74, 1100 Wien', 'www.blej.at'].every(part => deal.description?.includes(part))) {
    return { displayTitle: '10 % auf das Sortiment, 15 % auf Süßwaren',
      displayLocation: 'Buchengasse 74, 1100 Wien', districts: ['1100'] };
  }
`;
const priorSeo='throw Error("must not execute the SEO generator");\nfunction cardDetails(deal, article) {\n  return {};\n}\n';
const updatedSeo=priorSeo.replace('  return {};', displayCase+'  return {};');
const seoChanges={[seoPath]:updatedSeo,[seoTest]:'throw Error("must not run the SEO tests");',
  'docs/angebote-wien-heute.html':'new offers page'};

test('only the upstream Meta producer can retain a concurrent SEO display card without running the overdue feed sweep',t=>{
  const f=fixture(t,{[seoPath]:priorSeo,[seoTest]:'// prior tests'});
  const parent=f.advance(seoChanges);
  for(const scope of [{GITHUB_WORKFLOW:'Central Deal Dispatch'},{GITHUB_REF:'refs/heads/feature'},{GITHUB_REPOSITORY:'other/repo'}]){
    const refused=f.run(all,{...producer,...scope});
    assert.equal(refused.status,1,refused.log);
    assert.match(refused.log,/publication inputs changed on main/);
    assert.equal(f.main(),parent);
  }
  const outside=f.run(all,{...producer,META_INSTAGRAM_COLLECTOR_STAGE_PARENT:f.base},'scripts/commit-generated.mjs');
  assert.equal(outside.status,1,outside.log);
  assert.match(outside.log,/Invalid Meta Instagram isolated staging scope/);
  const ok=f.run(all,producer);
  assert.equal(ok.status,0,ok.log);
  assert.match(ok.log,/Optional feed audit deferred/);
  assert.equal(ok.receipt,'published_commit='+f.main()+'\npublished_parent='+parent+'\n');
  assert.equal(f.git(f.remote,'show','main:'+seoPath),updatedSeo.trim());
  assert.equal(f.git(f.remote,'show','main:'+seoTest),seoChanges[seoTest]);
  assert.equal(f.git(f.remote,'show','main:docs/angebote-wien-heute.html'),'new offers page');
  assert.ok(f.git(f.remote,'diff','--name-only',parent,'main').split('\n').every(file=>all.slice(3).includes(file)));
  assert.deepEqual(f.read(pending).deals,[{id:'candidate'}]);
});

test('SEO display exception refuses executable additions, expiry changes, private data and collector conflicts',t=>{
  const f=fixture(t,{[seoPath]:priorSeo,[seoTest]:'// prior tests'});
  for(const text of [
    updatedSeo.replace('displayTitle:', 'expiryLabel:'),
    updatedSeo.replace('Buchengasse 74, 1100 Wien\', districts', "Buchengasse ' + runCode() + '74', districts"),
    updatedSeo.replace("deal.expiryDay ===", "deal.expiryDay ="),
    updatedSeo.replace('  return {};', '  return computeEligibility(deal);'),
    updatedSeo.replace('function cardDetails', 'function selectDeals() { return []; }\nfunction cardDetails'),
    updatedSeo+'\nrunCode();\n',
  ]) {
    const parent=f.advance({...seoChanges,[seoPath]:text});
    const result=f.run(all,producer);
    assert.equal(result.status,1,result.log);
    assert.match(result.log,/publication inputs changed on main/);
    assert.equal(result.receipt,'');
    assert.equal(f.main(),parent);
  }
  const clean=f.advance(seoChanges);
  write(f.local,state,{version:4,sessionid:'123456'+':'+'z'.repeat(30)});
  const secret=f.run(all,producer);
  assert.equal(secret.status,1,secret.log);
  assert.match(secret.log,/Private data must not be published/);
  assert.equal(secret.receipt,'');
  assert.equal(f.main(),clean);
  const parent=f.advance({[scan]:{version:9}});
  const conflict=f.run(all,producer);
  assert.equal(conflict.status,1,conflict.log);
  assert.match(conflict.log,/publication inputs changed on main/);
  assert.equal(f.main(),parent);
});

for(const mode of ['ordinary','SEO','owner photo'])test('worker commits only its media fields, counters and verified candidates to a fresh parent, '+mode,async t=>{
  const seo=mode==='SEO';
  const f=mode==='owner photo'?await photoFixture(t):fixture(t,seo?{[seoPath]:priorSeo,[seoTest]:'// prior tests'}:{});
  if(mode==='owner photo') await f.replace(1,'#752524');
  if(seo)f.advance({...seoChanges,[seoPath]:priorSeo.replace('  return {};',[
    "  if (deal.id === 'power-coffee') {",
    "    return { displayTitle: 'Kaffee zum halben Preis' };",
    "  }",
    "  return {};",
  ].join('\n'))});
  const args=['--message','Meta Instagram deals 2026-12-22T11:42Z','--files',report,state,pending,evidence];
  const env={INSTAGRAM_MEDIA_WORKER:'1',GITHUB_RUN_ID:'4411',
    ...(mode!=='ordinary'?{...producer,GITHUB_WORKFLOW:'Instagram Media Review'}:{})};
  write(f.local,state,{version:4,hashtagIds:{fake:'fake'},mediaBacklog:[],mediaEvidence:{a:{privateWork:true}}});
  write(f.local,report,{status:'degraded',generatedAt:at(0),finishedAt:at(1000),runProvenance:{runId:'4411'},
    mediaWorker:true,backlogOnly:true,replayMode:'stored-originals',configured:{adLibrary:false},
    discoveryWork:{},freshPostsFetched:0,newDeals:1,candidateAudit:[{private:'private caption'}],
    sources:{adLibrary:{fetched:0},instagramGraph:{fetched:0,requestBudget:{requests:0},mediaEvidence:{
      evaluationProfile:'instagram-evaluation',totalModelCalls:1,visionCalls:1,analyzed:1,withOcrText:1,
      backlogPending:0,backlogExpired:0,runtimeDeferred:0,unconfirmedRequests:0,totalTokens:42,
      localReview:{remaining:{awaitingModel:0,mediaRetry:0,unattempted:0,recheck:0,incomplete:0}}}}}});
  const base=f.main();
  assert.equal(f.run(args,{...env,GITHUB_RUN_ID:'4412'}).status,1);
  assert.equal(f.main(),base);
  const result=f.run(args,env);
  assert.equal(result.status,0,result.log);
  if(mode==='owner photo') {
    assert.match(result.log,/Optional feed audit deferred/);
    assert.deepEqual(f.read(ownerFile).decisions,f.existing);
    assert.deepEqual(f.read(feed).deals,f.deals);
    assert.ok(f.git(f.remote,'diff','--name-only',base,'main').split('\n')
      .every(file=>[state,pending,evidence,'source-state/instagram-media-report.json'].includes(file)));
  }
  assert.deepEqual(f.read(report),{version:1});
  assert.deepEqual(f.read(state).hashtagIds,{wien:'verified'});
  assert.ok(f.read(state).mediaEvidence.a.privateWork);
  const summary=f.read('source-state/instagram-media-report.json');
  assert.equal(summary.totalTokens,42);
  assert.equal(summary.modelCalls,1);
  assert.ok(!JSON.stringify(summary).includes('private caption'));
  assert.equal(f.read(scan).version,1);
  assert.equal(f.read(pending).deals[0].id,'candidate');
});

test('failed persistence publishes only guarded metadata and real provider holds',t=>{
  const f=fixture(t);
  fs.unlinkSync(path.join(f.local,receipt));
  const result=f.run(args,{INTAKE_PERSISTED:'false',CANDIDATES_VERIFIED:'false'});
  assert.equal(result.status,0,result.log);
  assert.equal(f.read(state).mediaHoldUntil,at(3600000));
  assert.equal(f.read(scan).version,1);
  assert.deepEqual(f.read(pending),{deals:[]});
  assert.equal(f.read(evidence).generatedAt,at(0));
});

test('verified storage without candidate validation publishes scan progress only',t=>{
  const f=fixture(t);
  const result=f.run([...args,scan],{CANDIDATES_VERIFIED:'false'});
  assert.equal(result.status,0,result.log);
  assert.equal(f.read(scan).version,2);
  assert.deepEqual(f.read(pending),{deals:[]});
  assert.equal(f.read(evidence).generatedAt,at(0));
});

test('literal output list, target, private receipt and local source checks fail closed',t=>{
  const f=fixture(t), parent=f.main();
  const rejected=(argv=all,env={})=>{
    const result=f.run(argv,env);
    assert.equal(result.status,1,result.log);
    assert.equal(result.receipt,'');
    assert.equal(f.main(),parent);
  };
  rejected(all,{INTAKE_PERSISTED:'false'});
  rejected(all,{CANDIDATES_VERIFIED:'false'});
  rejected(all,{GIT_GENERATED_BRANCH:'another'});
  rejected(all,{GIT_DIR:'elsewhere'});
  rejected([...all,'--replace-conflicts']);
  rejected([...all,feed]);
  rejected([...args,scan,'docs/deals-pending-community.json',evidence]);
  write(f.local,pending,'{broken');
  rejected();
  write(f.local,pending,{deals:[]});
  write(f.local,manifest,{source:'meta-instagram',digest:'c'.repeat(64)});
  rejected();
  write(f.local,manifest,{source:'meta-instagram',digest:'b'.repeat(64)});
  write(f.local,receipt,{head:f.base,at:now});
  rejected();
  write(f.local,receipt,{head:parent,at:now});
  write(f.local,'reviews/ai-credit-policy.json',{changed:true});
  rejected();
  fs.unlinkSync(path.join(f.local,'reviews/ai-credit-policy.json'));
  write(f.local,report,{status:'degraded',discoveryWork:{publicationFailed:true}});
  rejected();
  fs.unlinkSync(path.join(f.local,report));
  fs.symlinkSync('meta-instagram-state.json',path.join(f.local,report));
  rejected();
});

test('rejects concurrent code, moderation or exclusive state changes before publishing',t=>{
  const f=fixture(t);
  for(const file of ['scripts/commit-generated.mjs','docs/deal-moderation.json',state,pending]) {
    const original=fs.readFileSync(path.join(f.other,file),'utf8');
    const parent=f.advance({[file]:{different:true}});
    const result=f.run();
    assert.equal(result.status,1,result.log);
    assert.match(result.log,/publication inputs changed on main/);
    assert.equal(result.receipt,'');
    assert.equal(f.main(),parent);
    f.advance({[file]:original});
  }
});

test('an unproven feed rotation never authorizes a publication',t=>{
  const f=fixture(t);
  const parent=f.advance({'reviews/feed-rotation.json':{version:1,day:'2026-12-22',picks:[],recent:[]}});
  const result=f.run();
  assert.equal(result.status,1,result.log);
  assert.match(result.log,/publication inputs changed on main/);
  assert.equal(result.receipt,'');
  assert.equal(f.main(),parent);
});

test('invalid live feed and private session data never reach main or GitHub output',t=>{
  const f=fixture(t);
  const before=JSON.parse(fs.readFileSync(path.join(f.local,feed)));
  const parent=f.advance({[feed]:{deals:[{id:'dupe'},{id:'dupe'}]}});
  const invalid=f.run();
  assert.equal(invalid.status,1,invalid.log);
  assert.match(invalid.log,/Invalid or duplicate live deal IDs/);
  assert.equal(invalid.receipt,'');
  assert.equal(f.main(),parent);
  const current=f.advance({[feed]:before});
  write(f.local,state,{version:4,sessionid:'123456'+':'+'z'.repeat(30)});
  const secret=f.run();
  assert.equal(secret.status,1,secret.log);
  assert.match(secret.log,/Private data must not be published/);
  assert.doesNotMatch(secret.log,/zzzzzzzz/);
  assert.equal(secret.receipt,'');
  assert.equal(f.main(),current);
});

function onFirstPush(f,action) {
  const bin=path.join(f.other,'shim');
  const script=path.join(bin,'git');
  const real=spawnSync('/bin/sh',['-c','command -v git'],{encoding:'utf8'}).stdout.trim();
  // The staged generator also pushes --porcelain, but only to its own
  // local repository. Inject the race at the real publisher boundary and
  // count *every* push from the publisher checkout, including retries.
  write(bin,'git',[
    '#!/bin/sh','set -eu','if [ "$1" = push ] && [ "$(pwd -P)" = "$PUBLISH_ROOT" ]; then',
    '  echo push >> "$ATTEMPTS"',
    '  [ "$2" = --porcelain ] && [ "$3" = origin ] || exit 123',
    '  [ "$("$REAL" remote get-url --push origin)" = "$PUBLISH_URL" ] || exit 124',
    '  if [ "$(wc -l < "$ATTEMPTS")" -eq 1 ]; then',action,'  fi','fi','exec "$REAL" "$@"','',
  ].join('\n'));
  fs.chmodSync(script,0o700);
  const attempts=path.join(f.other,'push-count');
  const result=f.run(all,{PATH:bin+path.delimiter+f.env.PATH,REAL:real,OTHER:f.other,ATTEMPTS:attempts,
    PUBLISH_ROOT:fs.realpathSync(f.local),PUBLISH_URL:pathToFileURL(f.remote).href});
  assert.ok(fs.existsSync(attempts),result.log);
  return {...result,count:fs.readFileSync(attempts,'utf8').trim().split('\n').length};
}

test('a late rejected non-fast-forward recomputes integrity on the winning feed before a new push',t=>{
  const f=fixture(t);
  write(f.other,feed,{deals:[{id:'race',title:'Fresh feed'}]});
  f.git(f.other,'commit','-m','Racing approval','--',feed);
  const parent=f.git(f.other,'rev-parse','HEAD');
  const result=onFirstPush(f,'    "$REAL" -C "$OTHER" push origin main');
  assert.equal(result.status,0,result.log);
  assert.equal(result.count,2);
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
  assert.deepEqual(f.read('reviews/live-deal-integrity-report.json').assessedIds,['race']);
  assert.equal(result.receipt,'published_commit='+f.main()+'\npublished_parent='+parent+'\n');
});

test('an ambiguous transport failure is never replayed or reported as successful',t=>{
  const f=fixture(t),parent=f.main();
  const result=onFirstPush(f,'    exit 128');
  assert.equal(result.status,1,result.log);
  assert.equal(result.count,1);
  assert.equal(result.receipt,'');
  assert.equal(f.main(),parent);
});

test('Meta producer can finish across isolated reports and a downstream Slack edit only',t=>{
  const f=fixture(t);
  const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',
    GITHUB_REF:'refs/heads/main',GITHUB_WORKFLOW:'Meta Instagram Deal Discovery'};
  const changes={'scripts/editorial-revisit.mjs':'// report only',
    'scripts/merchant-shadow/vienna.py':'# separate report',
    'scripts/vienna-archive/compare.mjs':'// archive comparison',
    'scripts/test-server-operations.mjs':'// report tests',
    'docs/deal-melden.js':'// public form',
    'scripts/test-business-draft.mjs':'// public form test',
    'scripts/test-automatic-photo-entrypoint.mjs':'// preview tests',
    'scraper/slack-notify.js':'throw Error("downstream must not run");'};
  const parent=f.advance(changes);
  for(const scope of [{GITHUB_WORKFLOW:'Central Deal Dispatch'},{GITHUB_REF:'refs/heads/feature'}]){
    const refused=f.run(all,{...env,...scope});
    assert.equal(refused.status,1,refused.log);
    assert.equal(f.main(),parent);
  }
  const done=f.run(all,env);
  assert.equal(done.status,0,done.log);
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
  assert.equal(f.git(f.remote,'show','main:scraper/slack-notify.js'),changes['scraper/slack-notify.js']);
  assert.deepEqual(f.read(pending).deals,[{id:'candidate'}]);
});
const dailyPath='reviews/2026-12-30-daily-blog.json';
const editorial={date:'2026-12-30',updates:[{slug:'restaurant-gutscheine-wien',change:'Öffnungszeiten geprüft.',
  sourceUrls:['https://example.invalid/angebote'],checkedAt:'2026-12-30T09:56:35+01:00'}]};
const pushFile='referrals-worker/src/daily-push.js';
test('upstream preserves simultaneous editorial notes and notification changes without publishing anything outside Meta',t=>{
  const f=fixture(t,{[pushFile]:'// prior'});
  const never='throw Error("notification worker must not be loaded");';
  const parent=f.advance({[dailyPath]:editorial,[pushFile]:never,
    'merchant-worker/test/daily-push-runtime.test.js':never,'scripts/test-blog-weekend.mjs':never});
  const denied=f.run(all,{...producer,GITHUB_WORKFLOW:'Central Deal Dispatch'});
  assert.equal(denied.status,1);
  assert.equal(f.main(),parent);
  const done=f.run(all,producer);
  assert.equal(done.status,0,done.log);
  assert.equal(f.git(f.remote,'rev-parse','main^'),parent);
  assert.deepEqual(f.read(dailyPath),editorial);
  assert.equal(f.git(f.remote,'show','main:'+pushFile),never);
  assert.deepEqual(f.read(pending).deals,[{id:'candidate'}]);
  assert.ok(f.git(f.remote,'diff','--name-only',parent,'main').split('\n')
    .every(file=>[...metadata,scan,pending,evidence].includes(file)));
});
test('new unrelated paths cannot bypass upstream input checks',t=>{
  const f=fixture(t,{[pushFile]:'// prior'});
  const reject=files=>{
    const parent=f.advance(files), result=f.run(all,producer);
    assert.equal(result.status,1,result.log);
    assert.match(result.log,/publication inputs changed/);
    assert.equal(f.main(),parent);
  };
  reject({[dailyPath]:{...editorial,date:'2026-12-31'}});
  reject({[dailyPath]:{...editorial,policy:{}}});
  reject({[dailyPath]:{...editorial,updates:[{...editorial.updates[0],sourceUrls:['file:///tmp/test']}]}});
  reject({[dailyPath]:editorial,'referrals-worker/src/other.js':'// unrelated name'});
  fs.unlinkSync(path.join(f.other,'referrals-worker/src/other.js'));
  fs.unlinkSync(path.join(f.other,pushFile));
  reject({});
  fs.symlinkSync('other.js',path.join(f.other,pushFile));
  reject({});
  fs.unlinkSync(path.join(f.other,pushFile));
  reject({[pushFile]:'// updated','scraper/meta-instagram-deals.js':'// changed collector'});
});
test('editing existing daily notes is still a source change',t=>{
  const f=fixture(t,{[dailyPath]:{...editorial,updates:[]}});
  const parent=f.advance({[dailyPath]:editorial});
  assert.equal(f.run(all,producer).status,1);
  assert.equal(f.main(),parent);
});
test('unrelated reports never authorize a mixed runtime change or a symlink',t=>{
  const f=fixture(t);
  const parent=f.advance({'scripts/editorial-revisit.mjs':'// report','scraper/meta-instagram-deals.js':'// changed'});
  assert.equal(f.run().status,1);assert.equal(f.main(),parent);
  f.git(f.other,'checkout','HEAD^','--','scraper/meta-instagram-deals.js');
  fs.unlinkSync(path.join(f.other,'scripts/editorial-revisit.mjs'));
  fs.symlinkSync('commit-generated.mjs',path.join(f.other,'scripts/editorial-revisit.mjs'));
  const next=f.advance({});
  assert.equal(f.run().status,1);assert.equal(f.main(),next);
});

const district='scripts/blog-district-guides.mjs';
const beforeGuide=[
  "export const districtReviewDay = '2026-12-03';",
  'export const newDistrictGuides = [',
  '  {',
  "    code: 1210, name: 'Floridsdorf', key: 'floridsdorf', photo: 'indian-meal', short: 'Abholrabatt',",
  "    modified: '2026-12-27', modifiedLabel: '27. Dezember 2026', freeReviewedOn: '2026-12-27',",
  "    focus: 'Abholen',",
  "    intro: 'Alter Text',",
  '    deals: [',
  '    ],',
  '    free: [',
  '    ],',
  '  },',
  '].map(guide => ({ ...guide, slug: guide.key }));',
  'export const districtGuideLinks = newDistrictGuides.map(g => [g.code,g.slug,g.short]);',
  '',
].join('\n');
const afterGuide=beforeGuide.replace("modified: '2026-12-27', modifiedLabel: '27.", "modified: '2026-12-29', modifiedLabel: '29.")
  .replace("focus: 'Abholen'", "focus: 'Buffet'").replace('Alter Text','Neuer Text')
  .replace('    free: [',[
    '    extraSections: [',
    "      ['essen', 'Buffet am Bahnhof?', `<p>Am Pius-Parsch-Platz</p>`],",
    '    ],',
    '    free: [',
  ].join('\n'));

test('Meta commit across the Vienna blog and SEO test changes preserves the guide and the new authenticated candidates',t=>{
  const f=fixture(t,{[district]:beforeGuide});
  const changes={[district]:afterGuide,'docs/blog/index.html':'new blog','docs/sitemap.xml':'<sitemap/>'};
  for(const name of ['blog-archive-review','blog-vienna-guides','generate-topic-guides','restaurant-guides',
    'test-blog-catchup','test-blog-weekend','test-vienna-seo-pages']) {
    changes['scripts/'+name+'.mjs']='throw Error("unrelated blog script must never run");\n';
  }
  const parent=f.advance(changes);
  const result=f.run();
  assert.equal(result.status,0,result.log);
  assert.equal(result.receipt,'published_commit='+f.main()+'\npublished_parent='+parent+'\n');
  assert.equal(f.git(f.remote,'show','main:'+district),afterGuide.trim());
  assert.deepEqual(f.read(pending).deals,[{id:'candidate'}]);
  assert.equal(f.read(scan).version,2);
});

test('guide changes cannot conceal runtime edits, altered district metadata, a policy change or a competing scan',t=>{
  const f=fixture(t,{[district]:beforeGuide});
  const rejected=changes=>{
    const parent=f.advance({'scripts/test-blog-weekend.mjs':'// article tests',...changes});
    const result=f.run();
    assert.equal(result.status,1,result.log);
    assert.match(result.log,/publication inputs changed on main/);
    assert.equal(result.receipt,'');
    assert.equal(f.main(),parent);
  };
  for(const unsafe of [
    afterGuide.replace('Buffet am Bahnhof?', "x' + dangerousCall() + 'x"),
    afterGuide.replace('Am Pius-Parsch-Platz','${dangerousCall()}'),
    afterGuide.replace("short: 'Abholrabatt'", "short: 'Changed listing'"),
    afterGuide.replace('guide.key','guide.name'),
    afterGuide+'throw Error("unrelated");\n',
  ]) rejected({[district]:unsafe});
  for(const file of ['scripts/test-blog-new.mjs','scripts/generate-seo-deals-page.mjs','docs/deal-moderation.json',scan]) {
    rejected({[district]:afterGuide,[file]:'changed'});
    f.git(f.other,'restore','--source=HEAD^','--staged','--worktree','--',file);
    f.advance({});
  }
  write(f.local,district,afterGuide);
  const local=f.run();
  assert.equal(local.status,1,local.log);
  assert.match(local.log,/publication source changed locally/);
});
