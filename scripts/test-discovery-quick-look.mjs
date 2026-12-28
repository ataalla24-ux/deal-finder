import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { quickLook, quickLookText } from '../scraper/discovery-quick-look.js';

const zip=s=>gzipSync(s).toString('base64');
const sha=s=>createHash('sha256').update(s).digest('hex');
const score=caption=>quickLook('meta-instagram',{item:{caption}});
const check=(source,item,expected,row={})=>assert.equal(quickLook(source,{...row,item}),expected,source);

test('food, openings, quantities, percentages, events and retail are signal classes only',()=>{
  for (const caption of [
    'Gratis Kaffee heute', 'GRATIS Döner!', '1 + 1 Pizza', '2 für 1 Kebab', '1plus1 Bubble Tea',
    'Kebap 1 €', 'Kaffee für 1,-', 'Pizza € 2,50', 'Schnitzel für €1', 'Kebap für 1 Euro', 'Kaffee um 1,00 €', 'Döner um 1,99 €', 'Ücretsiz kahve, free coffee!',
    '30% auf alle Schuhe','-25 % auf Hotelaufenthalte','20 Prozent Rabatt','50% off today','Sale –40% auf Bekleidung',
    'Konzert bei freiem Eintritt, Eintritt frei!','Gratis Kopfhörer','1+1 Bier alkoholfrei','Kein Gewinnspiel: Gratis Kaffee',
  ]) assert.equal(score(caption),'strong',caption);
  for (const caption of ['Neueröffnung in Wien','Soft opening','Aktion','#gratiskaffee','10% auf alle Produkte',
    'Gratis Kaffee und Wein auf der Karte', 'Ein Glas Bier oder eine Pizza gratis', 'Gratis Kaffee bei einem Kauf von 50 €','Gratis Pizza ab einem Bestellwert von 80 €','Bis zu 50 % reduziert',
    'Sonderangebot nur dieses Wochenende','Gutschein verfügbar','App-Deal für Mitglieder','Ücretsiz kahve',
  ]) assert.equal(score(caption),'possible',caption);
});

test('reject only clear noise, no inference from ordinary prices, names, URL or tracking fields',()=>{
  for(const caption of ['Gewinnspiel: 1+1 Pizza', 'Wir verlosen 2 Gutscheine', 'Giveaway: Free coffee',
    'Ein Gratis Bier','Happy Hour 2 für 1', 'Vorteilsclub der Stadt Wien: Gratis Pizza','Aktion bereits beendet: Gratis Kaffee',
    'Gratis Versand', 'Kostenlose Lieferung ab 70 €','Free shipping','Unser Kaffee ist nicht gratis'
  ]) assert.equal(score(caption),'excluded',caption);
  for (const caption of ['Täglich von 9 bis 17 Uhr geöffnet','Vegane Pizza 10,90 €','100% vegan','Döner 20,00 €','Wir haben gluten-free Pizza',
    'Cafe mit gratis WLAN','Kostenlose Stornierung im Hotel','Wir freuen uns auf euch','Wir haben 1+10 Veranstaltungen',
    'Kaffee um 11 Euro', 'Kaffee €10,99', 'Kaffee 11,01 €', 'Poster 2x1 m', 'Schnitzel für €12','Kaffee 7,0 €', 'Wir verkaufen 100% Arabica Kaffee', 'Vorteilsclub Wien Mobil',
  ]) assert.equal(score(caption),'no-signal',caption);
  assert.equal(score('Wir verlosen ein Geschenk.\nGratis Kaffee für alle.'),'possible');
  assert.equal(score('Gratis Kaffee und gratis Versand'),'strong');
  for(const s of ['','☕','€','https://shop.invalid/aktion/1+1','@gratiskaffee','Access denied, 1+1 Pizza'])
    assert.equal(score(s),'unclear');
  check('meta-instagram',{username:'deal',media_url:'https://example.test/1+1'},'unclear',
    {context:{account:{name:'Gratis Kaffee'}},evidence:{ai:{offerText:'Gratis Kaffee'}}});
  check('meta-instagram',{caption:'Normaler Text ohne Vorteil'},'unclear',{reason:'media-or-evidence-missing'});
});

test('graph text, reel thumbnail OCR, gallery, sampled video and voice use only original saved fields',()=>{
  const text='Gratis Kaffee';
  for(const evidence of [
    {ocrText:text},{previewText:text},{speech:text},{panels:{parts:['Beispiel',text]}},
    {segments:{1:{frames:[{text}]}}},{segments:{0:{voice:[{text}]}}}
  ]) check('meta-instagram',{caption:'Wir haben offen'},'strong',{evidence});
  check('meta-instagram',{children:{data:[{caption:text}]}},'strong');
  check('wien-combined',{hashtag:'aktion',raw:{caption:'Liebe Grüße aus Wien'}},'no-signal');
  check('wien-combined',{raw:{children:{data:[{caption:text}]}}},'strong');
  check('instagram-ai',{preview:{captionEvidence:'open-graph-header-only',title:text,bodyText:text}},'unclear');
  check('instagram-ai',{preview:{captionEvidence:'exact-original-caption',description:text}},'strong');
  check('instagram-ai',{sourceDeal:{media:{caption:text}}},'strong');
  check('instagram-ai',{snippet:text},'strong');
  check('instagram-ai',{sourceDeal:{metaGraphOcrText:text}},'strong');
  check('instagram-ai',{preview:{loginWall:true,bodyText:text}},'unclear');
  check('instagram-daily',{data:{ogDescription:text}},'strong');
  for(const source of ['tiktok-import','tiktok-browser']) check(source,{data:{description:text}},'strong');
  check('apify-discovery',{},'strong',{ocr:{identifier:text}});
  check('apify-import',{description:text},'strong');
  check('apify-discovery',{caption:text,blockedByModeration:true},'unclear',{ocr:{foo:text}});
  check('social-tavily-index',{receipt:text,url:'https://example.invalid/deal'},'unclear');
});

test('packed creative body and link fields verify against the exact canonical version',()=>{
  const bodies=['1+1 Pizza','Willkommen in unserer Filiale. '.repeat(200)];
  const json=JSON.stringify(bodies), item={id:'100',ad_creative_bodies:bodies};
  const version=sha(JSON.stringify({ad_creative_bodies:bodies,id:'100'}));
  const creativeArchive={codec:'gzip-json-v1',bytes:Buffer.byteLength(json),data:zip(json)};
  const row={version,kind:'ad'};
  check('meta-instagram',item,'strong',row);
  check('meta-instagram',{id:'100',creativeArchive},'strong',row);
  check('meta-instagram',{id:'101',creativeArchive},'unclear',row);
  check('meta-instagram',{id:'100',creativeArchive:{...creativeArchive,bytes:500}},'unclear',row);
  check('meta-instagram',{ad_creative_link_titles:['Gratis Kaffee']},'strong',row);
  check('meta-instagram',{page_name:'Schnäppchen',target_locations:['Gratis Pizza']},'unclear',row);
});

test('website capture reads protected blobs via callback, never a path or a digest',()=>{
  const html='<html><style>1+1</style><body><p>Heute Gratis <b>Kaffee</b>!</p></body></html>';
  const content=zip(html);
  const item={kind:'homepage',type:'text/html',html:sha(html),content:{page:'a'.repeat(64)}};
  const row={item}, source='vienna-websites';
  assert.equal(quickLook(source,row),'unclear');
  for(const value of [content,html,Buffer.from(html),gzipSync(html)]) assert.equal(quickLook(source,row,{readPage:r=>r===row?value:null}),'strong');
  assert.equal(quickLook(source,row,{readPage:()=>html+' other'}),'unclear');
  assert.equal(quickLook(source,row,{readPage:()=>{throw Error('private');}}),'unclear');
  check(source,{...item,content},'strong');
  check(source,{...item,content,kind:'sitemap'},'unclear');
  check(source,{...item,content,type:'application/pdf'},'unclear');
  check(source,{...item,content,status:'conditional'},'unclear');
  check(source,{pageVersion:sha('Gratis Pizza')},'unclear');
  check(source,{deal:{title:'Kaffee',description:'Doppelter Espresso gratis'}},'strong');
});

test('visible page words and alternative image text, never script, navigation, URL, hidden buttons or CSS',()=>{
  for (const source of ['vienna-merchants','food-providers','member-benefits','gutscheine','joe']) {
    check(source,{content:zip('<section><img src="/name" alt="Gratis D&ouml;ner"></section>')},'strong');
    check(source,{content:zip('<div>1 &plus; 1 Pizza</div>')},'strong');
    check(source,{content:zip('<div>Willkommen in Wien!</div><script>1+1</script><nav>Aktion</nav><div hidden>Kaffee gratis</div>'
      +'<picture><img src="gratis" /></picture><footer>Rabatt</footer><!-- Gratis Pizza --><div aria-hidden="true">Sale</div>')},'no-signal');
    check(source,{content:zip('Fehler: Access denied – 1+1')},'unclear');
    check(source,{content:'not-gzip'},'unclear');
    check(source,{content:zip('%PDF-1.6 Gratis Kaffee')},'unclear');
    check(source,{content:zip('<script>1+1 Unclosed')},'unclear');
  }
  check('joe',{content:zip(JSON.stringify([{heading:'Eröffnung',links:['Gratis Pizza']}]))},'possible');
  check('joe',{digest:sha('Gratis Kaffee')},'unclear');
  for(const source of ['churches','freikirchen','power']) check(source,{html:'<div>Freier Eintritt!</div>'},'strong');
  check('vienna-promo-radar',{article:{title:'Unsere Filiale',description:'Gratis Kaffee'}},'no-signal');
});

test('Firecrawl index/agent allowlist, no group, query, unrelated fields or fabricated offer from search limits',()=>{
  for(const name of ['firecrawl2','firecrawl4','firecrawl5','gastro2','food3']) {
    check(name,{raw:{metadata:{description:'Gratis Kaffee'}}},'strong');
    check(name,{kind:'agent',raw:{offer_description:'1+1 Pizza'}},'strong');
    check(name,{kind:'agent',raw:{item_given_away:'Gratis Kaffee'}},'strong');
    check(name,{kind:'group',raw:[{title:'Gratis Kaffee'}]},'unclear');
    check(name,{kind:'web',target:{query:'Gratis Kaffee'},raw:{description:'Frisches Brot ist da.'}},'no-signal');
  }
  check('flights',{kind:'fare',search:{maxPrice:10,query:'1+1 Pizza'}},'unclear');
  check('google',{title:'Gratis Kaffee'},'strong');
});

test('no external I/O or mutation, bounded damaged content and maliciously long strings',()=>{
  const row={item:{caption:'Gratis Kaffee bei @company. https://private.test?token=redact info@example.test +43 123 456 789'}};
  const original=structuredClone(row), text=quickLookText('meta-instagram',row);
  assert.doesNotMatch(text,/company|token|private|example|43/);
  assert.match(text,/Gratis Kaffee/);
  assert.deepEqual(row,original);
  check('power',{html:'<input x="'+' '.repeat(80000)+'1+1'},'unclear');
  check('power',{html:'<'.repeat(80000)},'unclear');
  check('gutscheine',{content:zip(' '.repeat(4194305)+'1+1')},'unclear');
  assert.ok(quickLookText('meta-instagram',{item:{caption:'y'.repeat(500000)}}).length<=262144);
  assert.ok(quickLookText('meta-instagram',{item:{caption:'y'.repeat(262140)},evidence:{ocrText:'word'}}).length<=262144);
  assert.equal(quickLookText('unknown',{item:{text:'Gratis Pizza'}}),'');
  check('meta-instagram',{id:'community:123',caption:'1+1 Pizza'},'unclear');
  assert.equal(quickLook('power',null),'unclear');
  assert.equal(quickLook('meta-instagram',{children:[{}],item:{caption:'1+1'}}),'unclear');
});
