import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { Socket } from 'node:net';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Firecrawl from '@mendable/firecrawl-js';
import { rotateEmptyFoodTag, chooseGastroFallbacks, gastroIndexRecorder, gastroYield, gastroSearchVariant, stopFirecrawl } from '../scraper/firecrawl-gastro-yield.js';
import { replayFallbacks, summarize } from './firecrawl-gastro-report.mjs';
import { buildFreshInstagramDealSearchQuery, buildFreshWebDealSearchQuery, inferFirecrawlSearchDealType, isConcreteFirecrawlSearchResult, searchFreshWebDeals } from '../scraper/firecrawl-search-utils.js';
import { selectScrapeTargets } from '../scraper/firecrawl-instagram-direct4-config.js';

const now = new Date('2026-12-29T07:00:00Z');
const fixture = process.argv[2] === '--offline' && process.argv[3];
if (fixture) {
  mock.timers.enable({apis:['Date'],now:+now});
  mock.method(Socket.prototype, 'connect', () => { throw Error('Offline verification only'); });
  const timer = global.setTimeout;
  mock.method(global, 'setTimeout', (fn, delay, ...args) => timer(fn, delay === 2000 ? 1 : delay, ...args));
  let hits = 0, agents = 0;
  mock.method(Firecrawl.prototype, 'search', async (query, params) => {
    assert.equal(params.limit,12);
    mock.timers.tick(7100);
    hits++;
    console.log('TEST:search');
    if (fixture === 'denied' && hits === 3) throw Object.assign(Error('forbidden'),{statusCode:403});
    if (fixture === 'missing') return {};
    if (fixture === 'sparse' && hits === 1) return {web:[
      {url:'https://example.invalid/',title:'invalid'},
      {url:'https://instagram.com/p/Fixture1234/',title:'Gewinnspiel'},
      {url:'https://instagram.com/p/Fixture1234/',title:'Gewinnspiel',description:'Verlosung'},
    ]};
    return {web:[]};
  });
  mock.method(Firecrawl.prototype, 'startAgent', async payload => {
    assert.equal(payload.maxCredits,2500);
    console.log('TEST:'+(payload.urls ? 'target' : 'broad'));
    if (payload.urls) {
      assert.equal(hits,10);
      assert.equal(payload.urls.length,1);
      assert.match(payload.urls[0],/^https:\/\/www\.instagram\.com\//);
      assert.equal(payload.model,'spark-1-mini');
    }
    return {id: 'offline-' + ++agents};
  });
  mock.method(Firecrawl.prototype, 'getAgentStatus', async id =>
    ({id, success:true, status:'completed', creditsUsed:0, data:{deals:[]}}));
  await import(pathToFileURL(join(process.cwd(),'scraper/firecrawl-instagram-direct4.js')).href);
} else {
  test('Specific 1+1 offers, quantities, purchase extras and ambiguous prices', () => {
    for (const text of ['Heute 1 + 1 Pizza', '2für1 Döner', '2-für-1 Eis', '2 fuer 1 Kaffee',
      'Zwei zum Preis von einer','Zwei Pizzen zum Preis von einer','BOGO Coffee',
      'Zweiter Teller gratis für Mitglieder','Zu jedem Döner ein zweiter gratis',
      'Ein zweites gleiches Menü kostenlos', '2-für-1-Angebot: ein Aktionsprodukt kaufen, das gleiche zweite gratis erhalten', 'buy one get one free', '１＋１ Pizza']) {
      assert.equal(inferFirecrawlSearchDealType(text),'bogo',text);
      assert.ok(isConcreteFirecrawlSearchResult(text),text);
    }
    for (const text of ['3 Döner zum Preis von 2','2+1 Pizza gratis', '3+1 gratis',
      'Gratis Kaffee ab 10 €','TV kaufen und Soundbar gratis', 'Tiramisu gratis zu jedem Döner',
      'Gratis-Nachfüllung','2 für 1,50 €','2 für 1 €', '1+10', '11+1', '1+1 per Cashback',
      '2 für 1. Zwei Schnitzel kosten insgesamt 8 €. Einzeln kostet das Schnitzel 4 €.',
      'Testmonat gratis. Die Mitgliedschaft startet im Jänner.', '20 % Rabatt. SMS gratis per SMS',
      'Brot gratis pro Bestellung','Gratis-Donut für 5,50 €','kein 1+1','BOGO 50% off','Kategorie „1+1 Deals“','Zweiter Burger um 50 % günstiger']) {
      assert.equal(inferFirecrawlSearchDealType(text),'rabatt',text);
    }
    assert.equal(inferFirecrawlSearchDealType('Gratis Kaffee mit der App'),'gratis');
    assert.equal(isConcreteFirecrawlSearchResult('Gewinnspiel 1+1 Pizza'),false);
    assert.equal(isConcreteFirecrawlSearchResult('2 für 1,90 €'),false);
  });

  test('Fair target rotation obeys same-day history and never promotes web, failed or protected targets', () => {
    const targets = selectScrapeTargets(now).map(t => ({...t,status:'search-empty',searchCandidates:0}));
    const first = chooseGastroFallbacks(targets,now,1)[0];
    const earlier = [{startedAt:new Date(+now-1000),diagnostics:{sourceStats:[{...first,fallbackAttempted:true}]}}];
    assert.notEqual(chooseGastroFallbacks(targets,now,1,earlier)[0].id,first.id);
    assert.notEqual(chooseGastroFallbacks(targets,now,1,[],earlier)[0].id,first.id);
    assert.deepEqual(chooseGastroFallbacks(targets,now,0),[]);
    assert.deepEqual(chooseGastroFallbacks([
      {...first,status:'failed-search'}, {...first,searchCandidates:1}, {...first,searchOnly:true},
      {...first,id:'account:mosquito_mexican'}, {...first,kind:'web-deal-list'},
      {...first,status:'search-empty',searchError:'failure'}, {...first,fallbackAttempted:true},
    ],now,1),[]);
    for (const status of [401,402,403,429]) assert.equal(stopFirecrawl({status}),true);
    for (const message of ['Quota exceeded','insufficient credits','Too many requests']) {
      assert.equal(stopFirecrawl({message}),true);
    }
    assert.equal(stopFirecrawl({cancelled:false}),true);
    assert.equal(stopFirecrawl({message:'unexpected payload'}),false);
  });

  test('one quiet food tag can borrow a productive index slot, never a new endpoint, agent budget or failed attempt', () => {
    const tag = name => ({ kind: 'instagram-hashtag', url: 'https://www.instagram.com/explore/tags/' + name + '/' });
    const quiet = tag('quiet'), other = tag('other'), proven = tag('viennafoodie');
    const slots = [quiet,other];
    const record = (days, target, n, status = 'completed-search') => ({
      startedAt: new Date(+now - days * 86400000).toISOString(),
      diagnostics: { sourceStats: [{ ...target, status, rawCandidates: n, searchCandidates: n }] },
    });
    const blanks = [1,2,3].map(d => record(d, quiet, 0, 'search-empty'));
    const peers = [record(2, proven, 2), record(7, tag('unknown'), 12)];
    const run = (history, otherRuns = peers) => rotateEmptyFoodTag(slots,[proven],history,otherRuns,now);
    assert.deepEqual(run(blanks), [{ ...proven, searchOnly: true, replaces: quiet.url },other]);
    assert.deepEqual(run(blanks.slice(1).concat(record(1,quiet,0,'failed-search'))),slots);
    assert.deepEqual(run(blanks.concat(record(.5,quiet,1))),slots);
    assert.deepEqual(run(blanks,peers.concat(record(.5,proven,1))),slots);
    assert.deepEqual(run([7,8,9].map(n => record(n,quiet,0))),slots);
    assert.deepEqual(run(blanks,[]),slots);
    const measured = [{url:proven.url}];
    const verified = {id:'offer',url:'post',discoveredAt:now.toISOString(),discoveryTarget:proven.url};
    gastroYield(measured,[verified],[verified],[],now);
    assert.equal(measured[0].newVerified,1);
  });

  test('Index recorder preserves source rows and storage failures, and detects invalid results', async () => {
    const stat = {}, rows = [{url:'private',title:'private'}];
    gastroIndexRecorder(stat,original=>assert.equal(original,rows))(rows);
    assert.deepEqual(stat,{indexRows:1});
    assert.throws(()=>gastroIndexRecorder({},()=>{throw Error('checkpoint');})(rows),/checkpoint/);
    await assert.rejects(searchFreshWebDeals({search:async()=>({})},'https://example.invalid/',
      {requireWebResults:true}), /web result/);
  });

  test('Distinct yield excludes history, previous output, unrelated targets and unverified rows', () => {
    const fresh = {id:'a',url:'url:a',discoveryTarget:'one',type:'bogo',discoveryMethod:'firecrawl-agent',discoveredAt:now.toISOString()};
    const old = {...fresh,id:'old',discoveredAt:'2026-12-25T01:00:00Z'};
    const pending = {...fresh,id:'already-pending'};
    const newRow = {...fresh,id:'held'};
    const indexed = {...fresh,discoveryTarget:'two',discoveryMethod:'firecrawl-search'};
    const stats = [{id:'one', indexRows:7,validUrls:6, concreteUrls:4, searchCandidates:1},{id:'two'}];
    const total = gastroYield(stats,[fresh,fresh,old,pending,newRow,indexed],[fresh,old,pending],[pending],now);
    assert.deepEqual(total,{schemaVersion:1,successfulIndexes:1,indexRows:7,validUrls:6,concreteUrls:4,
      searchCandidates:1,freshNormalized:3,freshVerified:2,newVerified:1,newVerifiedPairs:1});
    assert.equal(stats[0].agentNewVerified,1);
    assert.equal(stats[1].newVerified,0);
    assert.doesNotMatch(JSON.stringify(stats),/already-pending|url:a|discoveryMethod/);
  });

  test('Two fixed comparison pairs, unchanged default search and a same-weekday crossover without extra calls', () => {
    const urls = ['https://www.instagram.com/explore/tags/wienfood/',
      'https://www.instagram.com/explore/tags/gratiswien/', 'https://www.instagram.com/tastyfood.vienna/',
      'https://www.preisjaeger.at/gruppe/lebensmittel'];
    assert.equal(gastroSearchVariant('https://www.ikea.com/at/de/offers/',now,'1'),'standard');
    for (let n=0; n<14; n++) {
      const current = new Date(+now + n*86400000);
      assert.equal(urls.filter(u=>gastroSearchVariant(u,current,'1')==='pair').length,2);
      for (const url of urls) {
        const trial = gastroSearchVariant(url,current,'1');
        assert.equal(gastroSearchVariant(url,current,undefined),'standard');
        assert.notEqual(trial,gastroSearchVariant(url,new Date(+current+7*86400000),'1'));
        const make = url.includes('instagram') ? buildFreshInstagramDealSearchQuery : buildFreshWebDealSearchQuery;
        const defaults = make(url,{now:current,foodFocus:true});
        const query = make(url,{now:current,foodFocus:true,gastroVariant:trial});
        assert.equal(defaults === query,trial==='control');
        assert.equal(defaults.split(' after:')[1],query.split(' after:')[1]);
        assert.ok(query.length <= defaults.length && query.includes('"1+1"'));
      }
    }
  });

  test('Historical missing values stay unknown, reports split trial arms and keep attempted slots bounded', () => {
    const stat={id:'hashtag:one',kind:'instagram-hashtag',url:'https://example.invalid/',status:'completed',searchCandidates:0};
    const run={startedAt:now.toISOString(),diagnostics:{sourceStats:[stat]}};
    const from = new Date(+now-86400000);
    assert.equal(summarize([run],from,now).measuredTotals,null);
    assert.equal(replayFallbacks([run],[],from,now).simulatedAttempts,1);
    const measured = ['pair','control'].map(searchVariant=>({startedAt:now.toISOString(),
      diagnostics:{gastroYield:{schemaVersion:1,indexRows:4},sourceStats:[{...stat,indexRows:4,searchVariant}]}}));
    const results=summarize(measured,from,now);
    assert.equal(results.byTarget.length,2);
    assert.equal(results.measuredTotals.indexRows,8);
  });

  test('Whole collector offline, ten index slots before at most one fallback, two broad passes, provider stops', () => {
    const root = fileURLToPath(new URL('../',import.meta.url));
    const dir = mkdtempSync(join(tmpdir(),'firecrawl4-offline-'));
    try {
      cpSync(join(root,'scraper'),join(dir,'scraper'),{recursive:true});
      for (const name of ['sentry','node_modules','package.json','scripts']) symlinkSync(join(root,name),join(dir,name));
      mkdirSync(join(dir,'docs'));
      for (const scenario of ['sparse','missing','denied','disabled']) {
        const log = execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--offline',scenario],{
          cwd:dir, encoding:'utf8',timeout:15000,
          env:{PATH:process.env.PATH,SENTRY_DISABLED:'1',FIRECRAWL_API_KEY4:'offline-fixture',
            FIRECRAWL_API_URL:'https://offline.invalid',FIRECRAWL_POST_VERIFY_MAX:'0',
            FIRECRAWL4_MAX_AGENT_FALLBACKS:scenario === 'disabled' ? '0':'1'},
        });
        const calls = log.split('\n').filter(s=>s.startsWith('TEST:'));
        const report = JSON.parse(readFileSync(join(dir,'docs/deal-pipeline-last-run-firecrawl4.json'),'utf8'));
        const fallback = scenario === 'sparse';
        const stopped = scenario === 'denied';
        assert.deepEqual(calls, [...Array(stopped ? 3 : 10).fill('TEST:search'),
          ...(fallback ? ['TEST:target']:[]), ...(stopped ? []:['TEST:broad','TEST:broad'])],scenario);
        assert.equal(report.diagnostics.agentFallbacks, Number(fallback));
        assert.equal(report.diagnostics.gastroYield.indexRows,fallback?3:0);
        assert.equal(report.diagnostics.gastroYield.validUrls,fallback?1:0);
        assert.equal(report.diagnostics.gastroYield.successfulIndexes,stopped?2:scenario==='missing'?0:10);
        assert.equal(report.diagnostics.gastroYield.concreteUrls,0);
        assert.equal(report.diagnostics.sourceStats.length,stopped?3:12);
        assert.equal(report.counts.acceptedDeals,0);
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
}
