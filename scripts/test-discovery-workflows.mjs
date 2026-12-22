import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {discoveryPendingSources} from '../scraper/discovery-work-handoff.js';

const workflows={
  gutscheine:{gutscheine:'node scraper/gutscheine-scraper.js'},
  'member-benefits':{'member-benefits':'node scraper/member-benefits-scraper.js'},
  'flights-vienna':{flights:'node scraper/flights-vienna-scraper.js'},
  'churches-wien':{churches:'python3 wien_deals/church_scraper.py'},
  'freikirchen-wien':{freikirchen:'python3 wien_deals/freikirchen_scraper.py'},
  'instagram-media-worker':{'meta-instagram':'node scraper/meta-instagram-deals.js'},
  'meta-instagram-deals':{'meta-instagram':'node scraper/meta-instagram-deals.js'},
  'wien-deals-combined':{'wien-combined':'node scraper/wien-deals-combined.js'},
  'apify-discovery':{'apify-discovery':'node scraper/apify-food-discovery.js --run'},
  'apify-instagram-daily':{'apify-import':'node scraper/import-apify-instagram-deals.js'},
  'instagram-ai-agent':{'instagram-ai':'npm run instagram:ai'},
  'power-scraper':{power:'node scraper/power-scraper.js'},
  'firecrawl-food-key2':{food3:'node scraper/firecrawl-food3.js'},
  'firecrawl-gastro-key1':{gastro2:'node scraper/firecrawl-gastro2.js'},
  'firecrawl-consumables-key3':{firecrawl2:'node scraper/firecrawl-consumables.js'},
  'firecrawl-instagram-key4':{firecrawl4:'node scraper/firecrawl-instagram-direct4.js'},
  'firecrawl-instagram-key5':{firecrawl5:'node scraper/firecrawl-instagram-gastro5.js'},
  'vienna-daily-websites':{'vienna-websites':'node scripts/vienna-daily.mjs --run'},
  'vienna-merchant-discovery':{'vienna-merchants':'node scripts/discover-vienna-merchants.mjs'},
  'food-provider-discovery':{'food-providers':'node scraper/food-provider-discovery.js --run'},
  'firecrawl-daily-sync':{'instagram-daily':'node scraper/instagram-daily-sync.js',joe:'node scraper/joe-scraper.js',
    'vienna-promo-radar':'node scraper/vienna-promo-radar.js'},
  'tiktok-deals':{'tiktok-browser':'node scraper/tiktok-deals-scanner.js','tiktok-import':'node scripts/import-tiktok-browser-posts.mjs',
    'social-tavily-index':'node scripts/run-social-tavily-index.mjs'},
};
const read=name=>fs.readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
const steps=name=>read(name).split(/\n {6}- /).slice(1);
const command='node scripts/discovery-work.mjs preflight';
const publish='node scripts/discovery-work-publish.mjs --force';

test('active discovery collectors preflight required storage and have a failure-safe, scoped publisher',()=>{
  const covered=new Set();
  for(const [name,collectors] of Object.entries(workflows)) {
    const blocks=steps(name);
    for(const [source,run] of Object.entries(collectors)) {
      const inputs=blocks.filter(block=>block.split('\n').some(line=>line.trim()===run));
      assert.equal(inputs.length,1,source);
      for(const block of inputs) {
        assert.match(block,/DISCOVERY_STATE_KEY: .*secrets\.DISCOVERY_STATE_KEY/);
        assert.match(block,/DISCOVERY_STATE_REQUIRED: '1'/);
        assert.match(block,/DISCOVERY_STATE_DURABLE: .*'1'/);
        assert.ok(block.includes(command)&&block.indexOf(command)<block.indexOf(run),source+' preflight');
        const footer=blocks.slice(blocks.indexOf(block)+1).find(b=>b.split('\n').some(line=>
          line.includes(publish)&&line.slice(line.indexOf(publish)+publish.length).trim().split(/\s+/).includes(source)));
        assert.ok(footer,source+' final checkpoint');
        assert.match(footer,/if:.*always\(\)/);
        assert.match(footer,/DISCOVERY_STATE_DURABLE: '1'/);
        assert.doesNotMatch(footer,/continue-on-error|--skip-conflicts/);
      }
      covered.add(source);
    }
  }
  assert.deepEqual(covered,new Set(Object.keys(discoveryPendingSources).filter(name=>name!=='google')));
});

test('only the independent recovery worker resumes stored originals with identical guards',()=>{
  const live=steps('meta-instagram-deals').find(b=>b.startsWith('name: Collect official Meta'));
  const replay=steps('instagram-media-worker').find(b=>b.startsWith('name: Evaluate saved media'));
  assert.doesNotMatch(read('meta-instagram-deals'),/META_INSTAGRAM_REPLAY_STORED|resume_work/);
  assert.match(live,/META_INSTAGRAM_DEFER_REVIEW: .*inputs.stored_text_only .*inputs.validation_scan.*'0' .*'1'/);
  const worker=read('instagram-media-worker');
  assert.match(worker,/workflow_run:[\s\S]*branches: \[main\][\s\S]*types: \[completed\]/);
  assert.match(worker,/github.event.workflow_run.conclusion == 'failure'/);
  assert.match(worker,/github.event.workflow_run.display_title == 'Meta Instagram Deal Discovery'/);
  assert.match(read('meta-instagram-deals'),/run-name: .*inputs.health_only.*inputs.validation_scan.*inputs.stored_text_only.*github.workflow/);
  assert.match(replay,/META_INSTAGRAM_REPLAY_STORED: '1'/);
  assert.doesNotMatch(replay,/INSTAGRAM_ACCESS_TOKEN|META_AD_LIBRARY_ACCESS_TOKEN|INSTAGRAM_USER_ID/);
  const media=block=>Object.fromEntries([...block.matchAll(/^ +(META_INSTAGRAM_(?:MEDIA_\w+|AUDIO_READY|REQUIRE_SOURCE|ALLOW_WATCHLIST_VIENNA)): (.+)$/gm)]
    .map(([,name,value])=>[name,value.replace(/^\$\{\{ inputs.validation_scan && '[0-9]+' \|\| ('[0-9]+') \}\}$/,'$1')]));
  assert.deepEqual(media(replay),media(live));
  assert.ok(Object.keys(media(live)).length>=18);
});

test('the Community receipt precedes private discovery persistence and its fast path never depends on it',()=>{
  const central=steps('daily-digest');
  const ack=central.findIndex(b=>b.includes('node scraper/ack-community-submissions.js'));
  const publisher=central.findIndex(b=>b.includes(publish));
  assert.ok(ack>=0&&publisher>ack);
  assert.match(central[publisher],/id: save_discovery/);
  assert.match(central.find(b=>b.includes('node scripts/discovery-work.mjs report')),/steps\.save_discovery\.outcome == 'success'/);
  for(const block of central.filter(b=>b.includes(publish)||b.includes('node scripts/discovery-work.mjs report'))) {
    assert.match(block,/if:.*always\(\).*COMMUNITY_ONLY_DISPATCH != 'true'.*deferred != 'true'/);
  }
  assert.match(read('daily-digest'),/FOOD_PROVIDER_DISCOVERY_ENABLED: .*vars.FOOD_PROVIDER_DISCOVERY_ENABLED/);
});

test('always writers preserve holds but never publish unchecked or uncheckpointed candidates',()=>{
  for(const name of ['instagram-ai-agent','instagram-media-worker','meta-instagram-deals','apify-instagram-daily','apify-discovery',
    'food-provider-discovery','wien-deals-combined','tiktok-deals']) {
    const blocks=steps(name);
    const writer=blocks.find(b=>b.includes('CANDIDATES_VERIFIED:'));
    assert.ok(writer,name);
    assert.match(writer,/if:.*always\(\)/);
    const prefix=blocks.slice(0,blocks.indexOf(writer));
    const check=prefix.find(b=>b.includes('id: save_discovery\n'));
    assert.ok(check?.includes(publish),name);
    const expression=writer.match(/CANDIDATES_VERIFIED: \$\{\{ (.+) \}\}/)[1];
    const ids=[...expression.matchAll(/steps\.([\w-]+)\.outcome == 'success'/g)].map(m=>m[1]);
    assert.ok(ids.includes('save_discovery')&&ids.length>=2,name);
    for(const id of ids)assert.ok(prefix.some(s=>s.includes('id: '+id+'\n')),id);
    if(name==='instagram-ai-agent') {
      assert.ok(ids.includes('validate_instagram_ai'));
      assert.ok(prefix.some(s=>s.includes('id: validate_instagram_ai')&&s.includes('npm run instagram:ai:validate')));
    }
    const isInstagram=['meta-instagram-deals','instagram-media-worker'].includes(name);
    if(isInstagram) {
      assert.ok(ids.includes('validate_meta_report'));
      const verify=prefix.find(s=>s.includes('id: validate_meta_report'));
      assert.match(verify,name==='meta-instagram-deals'?/always\(\).*steps\.collector\.outcome == 'success'/:/always\(\).*steps\.media\.outcome == 'success'/);
      assert.match(verify,/node scripts\/verify-meta-instagram-report\.mjs/);
    }
    const ready=Function('steps','return ('+expression.replace(/steps\.([\w-]+)\.outcome/g,"steps['$1'].outcome")+')');
    const outcomes=Object.fromEntries(ids.map(id=>[id,{outcome:'success'}]));
    assert.equal(ready(outcomes),true,name);
    for(const id of ids)for(const outcome of ['skipped','failure','cancelled'])
      assert.equal(ready({...outcomes,[id]:{outcome}}),false,name+': '+id);
    // Only run the array assignment and print the resulting files. No Git,
    // network, GitHub credentials or real writer is used by this test.
    const guard=writer.match(/pending=\(\)\n +if \[ "\$CANDIDATES_VERIFIED" = 'true' \]; then pending=\([a-z0-9/ .-]+\); fi/)[0];
    const scanGuard=name==='meta-instagram-deals'?writer.match(/scan=\(\)\n +if \[ "\$INTAKE_PERSISTED" = 'true' \]; then scan=\([a-z0-9/ .-]+\); fi/)[0]:'';
    const command=isInstagram?'commit-meta-instagram.mjs':'commit-generated.mjs';
    const invocation=writer.split('node scripts/'+command);
    assert.equal(invocation.length,2,name);
    const files=invocation[1].match(/^[^\n]* --files ([a-z0-9/ .-]+ (?:"\$\{scan\[@\]\}" )?"\$\{pending\[@\]\}")\s*$/)[1];
    for(const value of ['true','false','']) {
      const run=spawnSync('/bin/bash',['-ec',guard+'\n'+scanGuard+"\nprintf '%s\\n' "+files],{encoding:'utf8',env:{CANDIDATES_VERIFIED:value,INTAKE_PERSISTED:value}});
      assert.equal(run.status,0,run.stderr);
      assert.match(run.stdout,/report\.json/);
      assert.equal(run.stdout.includes('docs/deals-pending-'),value==='true',name);
      if(isInstagram)assert.equal(run.stdout.includes('docs/instagram-graph-post-evidence.json'),value==='true');
      if(name==='meta-instagram-deals')assert.equal(run.stdout.includes('docs/meta-instagram-scan-state.json'),value==='true');
    }
  }
});
