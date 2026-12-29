import assert from 'node:assert/strict';

import {
  extractDealsFromHTML,
  hasConcretePowerDealSignal,
  shouldUseBrowserFallback,
} from '../scraper/power-scraper.js';

const source = {
  name: 'Test Cafe',
  url: 'https://example.com/deals',
  brand: 'Test Cafe',
  logo: 'TC',
  category: 'kaffee',
};

assert.equal(hasConcretePowerDealSignal('Angebote'), false);
assert.equal(hasConcretePowerDealSignal('Jetzt Aktionen entdecken'), false);
assert.equal(hasConcretePowerDealSignal('20 % Rabatt auf Kaffee'), true);
assert.equal(hasConcretePowerDealSignal('Zweiter Kaffee gratis'), true);
assert.equal(hasConcretePowerDealSignal('iPhone ab 949 EUR'), false);
assert.equal(hasConcretePowerDealSignal('Qualifiziert für Angebot: MacBook ab 1.289 EUR'), false);
assert.equal(hasConcretePowerDealSignal('Kostenlose Ressourcen für Lehrkräfte'), false);
assert.equal(hasConcretePowerDealSignal('Entdecke Tools von der ersten Zeile Code bis zu deiner ersten App'), false);
assert.equal(hasConcretePowerDealSignal('Matcha nur 2,50 EUR', source), true);
assert.equal(shouldUseBrowserFallback(new Error('HTTP 403')), false);
assert.equal(shouldUseBrowserFallback(new Error('HTTP 429')), false);
assert.equal(shouldUseBrowserFallback(new Error('Timeout after 8000ms')), true);
assert.equal(shouldUseBrowserFallback(new Error('HTTP 404')), false);

const deals = extractDealsFromHTML(`
  <a href="/angebote">Angebote</a>
  <a href="/sale">20 % Rabatt auf alle Kaffees</a>
  <a href="/shipping">Gratis Versand</a>
  <a href='/matcha'><span>Matcha</span> <strong>nur 2,50 EUR</strong></a>
`, source);

assert.equal(deals.length, 2);
assert.deepEqual(deals.map((deal) => deal.title).sort(), [
  '20 % Rabatt auf alle Kaffees',
  'Matcha nur 2,50 EUR',
]);
assert.ok(deals.every((deal) => deal.discoveredAt));
assert.ok(deals.every((deal) => !deal.pubDate));

const mediaSource = {name: 'MediaMarkt', brand: 'MediaMarkt', category: 'technik', url: 'https://www.mediamarkt.at/de/campaign/prospekte-angebote'};
for (const text of ['Kostenlos anmelden', 'Jetzt kostenlos registrieren', 'Kostenlose Anmeldung',
  'GRATIS "Basic-Lieferung" im Markt & online', 'GRATIS „Basic-Lieferung“ im Markt & online',
  'GRATIS &quot;Basic-Lieferung&quot; im Markt &amp; online']) {
  assert.equal(hasConcretePowerDealSignal(text, mediaSource), false, text);
}
assert.equal(hasConcretePowerDealSignal('Kostenlos anmelden und 10% Rabatt in der App sichern', mediaSource), true);
assert.equal(hasConcretePowerDealSignal('KitchenAid Küchenmaschine kaufen und Gratis Zubehör sichern!', mediaSource), true);
assert.equal(hasConcretePowerDealSignal('10% in der App', mediaSource), true);
assert.equal(hasConcretePowerDealSignal('10 % Rabatt auf die Küchenmaschine plus GRATIS „Basic-Lieferung“', mediaSource), true);
assert.equal(hasConcretePowerDealSignal('Gratis Zubehör zur Küchenmaschine und GRATIS „Basic-Lieferung“', mediaSource), true);

// Exact raw titles/URLs from Power run 45185714023, reconstructed as minimal links.
const mediaHtml = `
  <a href="/de/campaign/kitchenaid-zubehoer">KitchenAid Küchenmaschine kaufen und Gratis Zubehör sichern!</a>
  <a href="/de/myaccount/guest-newsletter">Kostenlos anmelden</a>
  <a href="/de/service/lieferung-montage#basic-lieferung">GRATIS &quot;Basic-Lieferung&quot; im Markt &amp; online ( Link führt auf eine externe Website )</a>
  <a href="/de/campaign/abverkauf-restposten">10% in der App</a>
`;
const mediaDeals = extractDealsFromHTML(mediaHtml, mediaSource);
assert.deepEqual(mediaDeals.map(deal => deal.title).sort(), ['10% in der App', 'KitchenAid Küchenmaschine kaufen und Gratis Zubehör sichern!']);
assert.deepEqual(mediaDeals.map(deal => deal.url).sort(), [
  'https://www.mediamarkt.at/de/campaign/abverkauf-restposten',
  'https://www.mediamarkt.at/de/campaign/kitchenaid-zubehoer',
]);

console.log('power scraper tests passed');

// Official pages use the same response and require a complete local card.
const {powerPages}=await import('../scraper/vienna-official-categories.js');
for(const s of powerPages) {
  const title=s.group==='supermarket'?'20 % Rabatt auf Bio-Äpfel':'Familienkonzert';
  const date=new Date('2026-12-17T00:00:00Z'),url=s.canonical||s.url;
  const card='<article><h2>'+title+'</h2><p>In 1010 Wien '+(s.group==='supermarket'?'':'Eintritt frei ')+'bis 18.12.2026</p></article>';
  const approved=extractDealsFromHTML(card,s,url,date);
  assert.equal(approved.length,1,s.name);
  assert.equal(approved[0].url,url);
  assert.equal(approved[0].reviewRequired,true);
  assert.equal(approved[0].validUntil,'2026-12-18');
  assert.deepEqual(extractDealsFromHTML(card,s,'https://other.invalid/',date),[]);
  for(const body of [card.replace('Wien','Graz'),card.replace('Wien','Wien ausgenommen'),card.replace('18.12','16.12'),
    card.replace('18.12','31.11'),card.replace('bis 18.12.2026',''),card.replace('Wien','Wien nur online'),
    card.replace('Wien','Wien mit Gutschein'),card.replace('Wien','Wien mit Prosecco'),
    card.replace('Wien','Wien mit Freibier'),card.replace('Wien','Wien Happy Hour'),
    card.replace('Wien','Wien ausgebucht'),card.replace('article','article hidden'),
    card.replace('<p>','<p style="display:none">'),'<a href="/">20 % Rabatt auf alles in Wien bis 18.12.2026</a>'])
    assert.deepEqual(extractDealsFromHTML(body,s,url,date),[],s.name+body);
}

const {summarizePowerSources}=await import('../scraper/power-scraper.js');
const mixed=[
  ...Array.from({length:31},()=>({status:'ok'})),
  {status:'ok',operationalStatus:'degraded'},
  {status:'ok',operationalStatus:'rate-limited'},
  ...Array.from({length:16},()=>({status:'error',operationalStatus:'degraded'})),
  ...Array.from({length:8},()=>({status:'deferred',operationalStatus:'cooldown'})),
];
const {counts,affected}=summarizePowerSources(mixed);
assert.deepEqual(counts,{sourceCount:57,healthySources:33,failedSources:16,deferredSources:8,degradedSources:18,warningSources:26});
assert.equal(counts.healthySources+counts.failedSources+counts.deferredSources,counts.sourceCount);
assert.equal(affected.length,26);
assert.throws(()=>summarizePowerSources([{status:'unexpected'}]),/Unknown Power/);

// These are synthetic pages. The ordinary card, recurring information and
// handover paths all use the same Vienna day. An old receipt never rolls on.
{
  const {cityPages,officialCards,currentCityCards}=await import('../scraper/vienna-official-categories.js');
  const now=new Date('2026-12-29T11:00:00Z');
  const byName=name=>cityPages.find(s=>s.name===name);
  const wien=byName('Wien Museum'), hgm=byName('Heeresgeschichtliches Museum'), kunst=byName('Kunsthalle Wien');
  const first='<main><p>Jeden ersten Sonntag im Monat freier Eintritt in die Dauer- und Sonderausstellungen aller Standorte.</p><div>1040 Wien, Karlsplatz 8</div><p>Geschlossen immer montags sowie am 1.1., 1.5. und 25.12.</p></main>';
  const arsenal='<main><p>Geschlossen am: 1. Jänner, Ostersonntag, 1. Mai, 1. November sowie 25. und 31. Dezember.</p><p>Führungen am ersten Sonntag kosten extra.</p><p>Freier Eintritt für alle an jedem ersten Sonntag im Monat.</p></main><footer><p>Heeresgeschichtliches Museum, Arsenal 1, 1030 Wien</p></footer>';
  const last='<main><h2>Kunsthalle Wien Museumsquartier und Karlsplatz</h2><p>An jedem letzten Sonntag im Monat ermöglicht das Dorotheum freien Eintritt zu allen Ausstellungen.</p></main>';
  const parse=(source,html,at=now)=>officialCards(html,source,source.url,at);
  for(const [source,html,day] of [[wien,first,'2027-01-03'],[hgm,arsenal,'2027-01-03'],[kunst,last,'2027-01-31']]) {
    const cards=parse(source,html);
    assert.equal(cards.length,1,source.name);
    const [deal]=cards;
    assert.equal(deal.validFrom,day); assert.equal(deal.validUntil,day);assert.equal(deal.validOn,day);
    assert.ok(deal.reviewRequired && !deal.approvedAt);
    assert.equal(deal.type,'gratis');
    assert.equal(deal.evidence.sourceUrl,source.url);
    const row={status:'ok',httpStatus:200,policyVersion:2,checkedAt:now.toISOString(),lastSuccessfulAt:now.toISOString(),
      cityPage:source.url,cityCards:cards,homepageDeals:[]};
    assert.deepEqual(currentCityCards(source,row,now),cards);
    assert.deepEqual(currentCityCards(source,row,new Date(+now+86400000)),[]);
    for(const forged of [{approvedAt:now.toISOString()},{validUntil:'2099-12-31'},{description:'Alles gratis'},
      {evidence:{...deal.evidence,recurrence:{...deal.evidence.recurrence,ordinal:'daily'}}}]) {
      assert.deepEqual(currentCityCards(source,{...row,cityCards:[{...deal,...forged}]},now),[]);
    }
    const beforeClose=new Date(day+'T22:59:59Z'), afterClose=new Date(day+'T23:00:00Z');
    const onDay=parse(source,html,beforeClose)[0];
    assert.equal(onDay.id,deal.id);
    assert.notEqual(parse(source,html,afterClose)[0]?.id,deal.id);
    assert.deepEqual(currentCityCards(source,{...row,checkedAt:beforeClose.toISOString(),lastSuccessfulAt:beforeClose.toISOString(),cityCards:[onDay]},afterClose),[]);
    assert.deepEqual(officialCards(html,source,source.url+'?x=1',now),[]);
    for(const bad of [html.replace('Sonntag','Samstag').replaceAll('Sonntag','Montag'),html.replace('<main>', '<main hidden>'),
      html.replace('Eintritt','Eintritt nur für Mitglieder'),html.replace('</main>','<p>Am Sonntag geschlossen.</p></main>'),
      html.replace('Sonntag','Sonntag ausgenommen').replaceAll('Eintritt','kein Eintritt')]) assert.deepEqual(parse(source,bad),[],source.name);
  }
  assert.deepEqual(parse(wien,first,new Date('2033-12-30T12:00:00Z')),[]); // 1 January 2034
  assert.deepEqual(parse(hgm,arsenal,new Date('2026-03-31T12:00:00Z')),[]); // Easter Sunday
  assert.deepEqual(parse(hgm,arsenal,new Date('2026-10-31T12:00:00Z')),[]); // 1 November
  assert.deepEqual(parse(hgm,arsenal.replace('1030 Wien','4020 Linz')),[]);
  assert.deepEqual(parse(kunst,last.replace('letzten','ersten')),[]);
  assert.equal(parse(kunst,last,new Date('2027-03-28T21:59:59Z'))[0].validOn,'2027-03-28');
  assert.equal(parse(kunst,last,new Date('2027-03-28T22:00:00Z'))[0].validOn,'2027-04-25');
  const explicit=term=>'<article><h2>Sonderausstellung</h2><p>Freier Eintritt in Wien '+term+'</p></article>';
  assert.equal(parse(wien,explicit('jeden ersten Sonntag im Monat'))[0].validOn,'2027-01-03');
  assert.equal(parse(wien,explicit('am 03.01.2027'))[0].validFrom,'2027-01-03');
  for(const term of ['am 03.01.2027 nur mit Anmeldung','am 06.12.2026','am 10.01.2027','jeden Sonntag','jeden ersten Sonntag im Monat, außer im Jänner'])
    assert.deepEqual(parse(wien,explicit(term)),[]);
}
