import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareWestfieldDetail, importWestfieldWeb } from './import-westfield-web.mjs';
import { parseWestfieldOffer } from '../scraper/centre-offers.js';

const script = fileURLToPath(new URL('./import-westfield-web.mjs', import.meta.url));
const at = '2026-01-02T10:00:00Z', now = new Date(at);
const host = 'https://www.westfield.com', scs = host + '/de/austria/scs/angebote';
const offer = '/de/austria/scs/restaurants/offers/rabatt/192033';
const shop = '/de/austria/scs/geschafte/offers/aktion/177195';
const link = href => '<a href="' + href + '">Mehr entdecken</a>';
const page = (body, count = 1, source = scs) => '<head><link rel="canonical" href="' + scs +
  '"><meta property="og:url" content="' + source + '"></head><main><h1>Aktuelle Angebote</h1>' +
  (count === null ? '' : '<p class="CategoryContent_numberOfItems__id">' + count + ' Angebote</p>') + body + '</main>';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'westfield-local-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  let id = 0;
  return html => {
    const file = path.join(root, 'private-name-' + ++id + '.html');
    fs.writeFileSync(file, html);
    return file;
  };
}

test('authorized local detail only compares a newer complete same-branch capture, never approves or renews', async t=>{
  const write=fixture(t);
  const url=host+offer;
  const html='<head><link rel="canonical" href="'+url+'"><meta property="og:url" content="'+url+'"></head>'+
    '<main><div class="OfferDetail_info__a"><h1>Westfield Club: -10% auf Kaffee</h1>'+
    '<p class="OfferDetail_date__b">18 Mär 2024 — 31 Dez 2027</p>'+
    '<div class="OfferDetail_branded-description__c">Nur für Westfield Club Mitglieder.</div></div>'+
    '<div class="OfferDetail_terms_and_conditions__c">Ausgenommen Gutscheine.</div>'+
    '<div class="OfferDetail_shop__c"><h1>ÜBER Muster</h1>'+
    '<a class="OfferDetail_shopCta__t" href="/de/austria/scs/geschafte/muster/73101">Mehr</a></div></main>'+
    '<footer><div class="MainFooter_centerAddress__abc"><div role="heading">Westfield Shopping City Süd</div>'+
    '<address>2334 Vösendorf</address></div></footer>';
  const row=parseWestfieldOffer(html,url,new Date(+now-86400000)).deal;
  assert.ok(row);
  const snapshot=structuredClone(row);
  const file=write(html);
  const compare=(input=file,time=at,rows=[row])=>compareWestfieldDetail(time,input,rows,now);
  assert.deepEqual(await compare(),{id:row.id,observedAt:now.toISOString(),comparisonOnly:true,status:'exact-content-match'});
  for(const changed of [html.replace('10%','20%'),html.replace('73101','73102'),html.replace('2027','2025'),
    html.replace('Ausgenommen Gutscheine','Ausgenommen Essen'),html.replace('2334 Vösendorf','1220 Wien'),
    html.replace('<main>', '<main style="display:none">'),html.replace('class="OfferDetail_terms','hidden class="OfferDetail_terms')])
    assert.equal((await compare(write(changed))).status,'centre-offer-changed-or-inactive');
  for(const invalid of [html.replace('scs','donauzentrum'),html.replace(/<meta.*?>/,''),html+html,
    html.replace('<head>', '<head><base href="https://invalid.test">'),page(link(offer))])
    await assert.rejects(compare(write(invalid)));
  await assert.rejects(compare(file,'2026-01-02T10:00:01Z'));
  await assert.rejects(compare(file,'2026-01-01T10:00:00Z'));
  await assert.rejects(compare(file,at,[row,row]));
  await assert.rejects(compare(file,at,[{...row,evidence:{...row.evidence,checkedAt:at}}]));
  await assert.rejects(compare(file,at,[{...row,officialFoodReverifiedAt:at}]));
  assert.deepEqual(row,snapshot);
});

test('offline CLI projects only public offer links and separates centres with shared IDs', t => {
  const write = fixture(t);
  const a = write(page(link(offer.replace('/de/', '/en/')) + link(host + offer) + link(offer) +
    '<script>throw Error("private-token")</script><div hidden>' + link(shop) + '</div><p>private-token</p>'));
  const b = write(page(link(offer)).replaceAll('/scs/', '/donauzentrum/'));
  const result = spawnSync(process.execPath, [script,'--observed-at',at,a,b], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const web = { observedAt:now.toISOString(), total:1, links:[host + offer], complete:true };
  assert.deepEqual(JSON.parse(result.stdout), { version:1, centres:{
    scs:{web}, donauzentrum:{web:{...web,links:[host + offer.replace('/scs/', '/donauzentrum/')]}} } });
});

test('missing totals, filtered views and incomplete public captures stay partial', t => {
  const write = fixture(t);
  const parse = html => importWestfieldWeb(at, [write(html)], now).centres.scs.web;
  for (const html of [page(link(offer), null), page(link(offer), 2), page(link(offer) + '<p>3 Angebote</p>'),
    page(link(offer) + '<button>Mehr anzeigen</button>'), page(link(offer) + '<a href="?page=2" rel="next">2</a>'),
    page(link(offer) + '<a href="?page=2">2</a>'), page(link(offer) + '<a href="?cursor=id">2</a>'),
    page('<div style="display: none">' + link(offer) + '</div>' + link(offer),2),
    page(link(offer) + '<input checked>'), page(link(offer) + '<button aria-pressed="true">Mode</button>'),
    page(link(offer), 1, scs + '?filter=mode'), page(link(offer)).replace('Aktuelle Angebote','Mode'),
    '<!-- saved from url=(0030)' + scs + '?q=member -->' + page(link(offer))]) {
    const web = parse(html);
    assert.deepEqual(web.links, [host + offer]);
    assert.equal(web.complete, false);
  }
  assert.equal(parse(page('', null)).total, null);
  assert.equal(parse(page('', 0)).complete,false);
  assert.equal(parse(page(link(offer)).replace(/<meta[^>]+>/,'' )).complete,false);
  assert.equal(parse(page('<nav>'+link(offer)+'</nav>')).complete,false);
  assert.equal(parse(page(link(offer)+'<button>Mehr Angebote anzeigen (12)</button>')).complete,false);
  assert.equal(parse(page(link(offer) + '<p>2 Angebote</p>')).total, null);
  assert.equal(parse(page(link(offer) + '<button hidden>Mehr laden</button>')).complete, true);
});

test('multiple files require the exact unbroken page chain before claiming completeness', t => {
  const write = fixture(t);
  const first = write(page(link(offer) + '<a rel="next" href="' + scs + '?page=2">Weiter</a>',2));
  const second = write(page(link(shop),2,scs+'?page=2'));
  const parse = files => importWestfieldWeb(at,files,now).centres.scs.web;
  assert.equal(parse([first]).complete,false);
  assert.equal(parse([first,second]).complete,true);
  assert.equal(parse([second,first]).complete,true);
  assert.equal(parse([first,first,second]).complete,false);
  assert.equal(parse([first,write(page(link(shop),2,scs+'?page=3'))]).complete,false);
  assert.equal(parse([first,write(page(link(shop),2))]).complete,false);
});

test('invalid links, tracking data, cross-centre routes and hostile inputs are never exported', t => {
  const write = fixture(t);
  for (const href of [offer.replace('/scs/', '/donauzentrum/'), 'https://other.invalid' + offer, '//other.invalid' + offer,
    offer + '?private-token', offer + '#private-token', 'javascript:' + offer, 'https://www.westfield.com@other.invalid' + offer]) {
    const file = write(page(link(shop) + link(href)));
    const web = importWestfieldWeb(at,[file],now).centres.scs.web;
    assert.deepEqual(web.links, [host + shop]);
    assert.equal(web.complete, false);
  }
  const bad = write(page(link(offer)).replace(scs, scs + '?private-token'));
  const result = spawnSync(process.execPath, [script, '--observed-at', at, bad], {encoding:'utf8'});
  assert.notEqual(result.status,0);
  assert.equal(result.stdout,'');
  assert.doesNotMatch(result.stderr,/private/);
  const ok = write(page(link(offer)));
  const symlink = ok + '.link';
  fs.symlinkSync(ok, symlink);
  for (const args of [[at,[]], [at,[symlink]], [at,[bad]], [at,[write('x'.repeat(4_000_001))]],
    [at,[write(page(link(offer)).replace('<head>','<head><base href="https://other.invalid">'))]],
    ['2026-01-02T10:00:01Z',[ok]],['2026-01-02',[ok]],['bad',[ok]]]) {
    assert.throws(() => importWestfieldWeb(...args,now));
  }
});
