import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInstagramDeliveryAudit, buildTikTokDeliveryAudit } from '../scraper/instagram-delivery-audit.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { filterDuplicateDealsInRun, normalizeDealWithGraphEvidence, validateAndDedupeDealsForSlack } from '../scraper/slack-notify.js';
import { getEditorialRoundupPromotionReason } from '../scraper/promotion-quality-utils.js';

const now = new Date('2026-11-10T21:25:42Z');
const candidate = (id, extra = {}) => ({ id, url: `https://www.instagram.com/p/${id}/`, originSource: 'instagram-ai-agent', ...extra });

test('delivery audit accounts for every row at its actual first blocking stage', () => {
  const candidates = ['moderated','excluded','seen','live','queued','blocked','duplicate','ready','sent'].map(id => candidate(id));
  const validation = { results: candidates.slice(5).map(deal => ({ deal, decision: {
    allowed: deal.id !== 'blocked', reasons: deal.id === 'blocked' ? ['kein konkretes Angebot erkennbar'] : [],
  } })) };
  const result = buildInstagramDeliveryAudit({ candidates: [...candidates, { id:'private',source:'community' }],
    stages: ['moderated','discovery-excluded','already-seen-post','already-live','already-queued']
      .map((reason,index) => ({ reason, deals:candidates.slice(index+1) })),
    validation, selected:candidates.slice(7), delivered:[{...candidates[7]}, {...candidates[8],slackTs:'1.2'}], now });
  assert.equal(result.extractedCandidates,9);
  assert.equal(Object.values(result.counts).reduce((a,b)=>a+b,0),9);
  assert.deepEqual(result.rows.map(row=>row.status), ['moderated','discovery-excluded','already-seen-post','already-live',
    'already-queued','validator-blocked','duplicate-in-run','selected-not-confirmed','slack-confirmed']);
  assert.deepEqual(result.rows[5].reasons,['kein konkretes Angebot erkennbar']);
});

test('collector acceptance and URL matches from another source are not delivery receipts', () => {
  const deal = candidate('x');
  const args = { candidates:[deal], stages:[], validation:{results:[]}, selected:[deal], now };
  assert.equal(buildInstagramDeliveryAudit({...args,delivered:[{...deal,id:'meta-x',slackTs:'123'}]}).counts['slack-confirmed'],undefined);
  assert.equal(buildInstagramDeliveryAudit({...args,selected:[]}).rows[0].status,'not-in-standard-lane');
});

test('TikTok delivery keeps confirmed message identities separate from retained and other-platform rows', () => {
  const fresh = { id: 'tiktok-new', url: 'https://www.tiktok.com/@cafe/video/123456789', originSource: 'tiktok-deals-scanner' };
  const retained = { ...fresh, id: 'tiktok-retained', slackTs: '1.5' };
  const foreign = candidate('instagram-new');
  const result = buildTikTokDeliveryAudit({ candidates: [fresh, retained, foreign],
    stages: [{ reason: 'already-queued', deals: [fresh, foreign] }],
    validation: { results: [{ deal: fresh, decision: { allowed: true } }] }, selected: [fresh],
    delivered: [{ ...fresh, slackTs: '2.3', slackThreadTs: '2.1' }], now });
  assert.equal(result.extractedCandidates, 2);
  assert.equal(result.counts['slack-confirmed'], 1);
  assert.equal(result.counts['already-queued'], 1);
  assert.equal(result.rows[0].slackTs, '2.3');
  assert.equal(result.rows[0].slackThreadTs, '2.1');
  assert.equal(result.rows[1].slackTs, '', 'old receipt is not a new send');
});

// Same structure as the real Mahrischer Spatz caption: a dated weekly menu,
// two undated alternatives, repeated by Graph and Instagram OG previews.
const caption = 'Mittagsmenue vom 09.11.–13.11.2026 in Wien. Suppe und Hauptgericht fuer nur € 14,90. '
  + 'Menue-Alternativen • Wiener Schnitzel mit Kartoffelsalat und Preiselbeeren '
  + '• Gebackenes Zanderfilet mit Kartoffel-Mayonnaise-Salat und Zitrone. Ybbsstrasse 25, 1020 Wien.';
const menu = { ...candidate('DfiAZS_R3e8'), source:'Instagram AI Agent', brand:'Mahrischer Spatz 1925',
  title:'Mittagsmenue inklusive Suppe fuer 14,90 EUR', description:'Menue vom 09.11. bis 13.11.2026, 1020 Wien.',
  category:'essen & trinken', type:'rabatt', distance:'1020 Wien', viennaVerified:true,
  sourcePublishedAt:'2026-11-09T18:47:24Z',sourcePublishedAtSource:'instagram-graph-timestamp',
  validFrom:'2026-11-09',validUntil:'2026-11-13',expires:'2026-11-13',metaGraphCaption:caption };
const inspect = text => async url => ({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{title:text,description:text}});

test('identical Graph/OG captions cannot invent multiple dated events; original policy stays strict', async () => {
  assert.equal(getEditorialRoundupPromotionReason(caption),'');
  assert.match(getEditorialRoundupPromotionReason([caption,caption,caption].join(' ')),/Mehrfach-Roundup/);
  const validation = await validateDealsForSlack([menu],{now,inspectDealUrlHealth:inspect(caption)});
  assert.deepEqual(validation.results[0].decision.reasons,[]);
  assert.equal(validation.allowedDeals.length,1);
  const wrapped = await validateDealsForSlack([menu],{now,inspectDealUrlHealth:async url => ({
    ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{
      title:`Mahrischer Spatz on Instagram: "${caption}"`,
      description:`${caption} - @mahrischer_spatz on November 9, 2026`,
    },
  })});
  assert.equal(wrapped.allowedDeals.length,1);
  const roundup = 'Gratis Kaffee in Wien: • Kaffeeaktion am 10.11.2026 in Lokal A, 1010 Wien. '
    + '• Gratis Pizza am 11.11.2026 in Lokal B, 1020 Wien.';
  const blocked = await validateDealsForSlack([{...menu,metaGraphCaption:roundup}],{now,inspectDealUrlHealth:inspect(roundup)});
  assert.ok(blocked.results[0].decision.reasons.some(reason=>reason.includes('Mehrfach-Roundup')));
  const conflictingWrapper = await validateDealsForSlack([menu],{now,inspectDealUrlHealth:inspect(`${caption} Gewinnspiel!`)});
  assert.ok(conflictingWrapper.results[0].decision.reasons.some(reason=>reason.includes('Gewinnspiel')));
});

test('duplicate evidence cleanup cannot relax age, ordinary-price, contest or foreign-city exclusions', async () => {
  const cases = [
    [{...menu,url:'https://www.instagram.com/p/DfIZoK6xzYU/',expires:'',validFrom:'',validUntil:''},caption,/älter als 7 Tage/],
    [{...menu,metaGraphCaption:'',title:'Mittagsmenue mit Suppe fuer 9,99 EUR',description:'Mittagsmenue mit Suppe fuer 9,99 EUR, 1020 Wien.'},'',/kein konkretes Angebot/],
    [menu,'Gewinnspiel: Gratis Kaffee in Wien zu gewinnen. Folge und kommentiere.',/Gewinnspiel/],
    [{...menu,city:'Graz',distance:'8010 Graz',viennaVerified:false},'Nur heute Gratis Kaffee in Graz',/Wien|Graz|Ort/],
  ];
  for (const [deal,text,expected] of cases) {
    const result=await validateDealsForSlack([{...deal,metaGraphCaption:text}],{now,inspectDealUrlHealth:inspect(text)});
    assert.equal(result.allowedDeals.length,0);
    assert.match(result.results[0].decision.reasons.join('; '),expected);
  }
});

test('one dated menu survives Graph and quoted or shortened previews without turning years into postcodes', async () => {
  const at=new Date('2026-12-29T22:48:00Z');
  const url='https://www.instagram.com/p/DhfUjyggCGc/', postKey='instagram:DhfUjyggCGc';
  const owner='beispiel_lokal', mediaId='18109195697564854';
  const caption='Verabschiedet das Jahr 2026! Grillplatte für 4 Personen ▪️ 4 Somun ▪️ 2x Kajmak '
    +'▪️ 2x Ajvar 💰 Alles zusammen für nur 100 € 📅 31.12.2026 🕖 Abholung bis 19:00 Uhr. '
    +'Jetzt telefonisch vorbestellen. Einen guten Rutsch! #Silvester2026 #Wien Neujahr2027';
  const published='2026-12-28T10:47:42.000Z', until='2026-12-31T23:59:59.999Z';
  const proof={postKey,url,ownerUsername:owner,mediaId,caption,isRepost:false,sourceAccountType:'merchant',
    graphAccepted:true,sourcePublishedAt:published,sourcePublishedAtSource:'instagram-graph-timestamp',
    verifiedAt:'2026-12-29T22:10:37.137Z',sourceTypes:['account'],sourceNames:['@'+owner]};
  const raw={id:'meta-ig-'+mediaId,url,source:'Instagram',originSource:'Meta Instagram Business Discovery',
    brand:'Beispiel Lokal',title:'Silvester-Grillplatte für vier Personen um nur 100 €',
    description:caption,caption,ownerUsername:owner,sourceAccountType:'merchant',type:'rabatt',
    category:'shopping',distance:'Wien',city:'Wien',viennaVerified:false,
    viennaEvidence:{verified:true,source:'instagram-caption-hashtag',detail:'#wien',scope:'city'},
    evidence:{mediaId,username:owner,sourceType:'account',sourceName:'@'+owner},
    sourcePublishedAt:published,sourcePublishedAtSource:proof.sourcePublishedAtSource,
    validFrom:'2026-12-31T00:00:00.000Z',validUntil:until,expires:until,expiryKind:'single',expirySource:'content-date'};
  const run=async (preview,post=proof,fields={})=>{
    const graphEvidence=new Map(post?[[postKey,post]]:[]);
    const input=normalizeDealWithGraphEvidence({...raw,...fields},'meta-instagram',graphEvidence);
    const result=await validateAndDedupeDealsForSlack([input],{now:at,graphEvidence,inspectDealUrlHealth:inspect(preview)});
    return result.validation.results[0].decision.reasons;
  };
  for (const preview of [caption, 'Restaurant auf Instagram: "'+caption+'".',
    caption.replace('Neujahr2027','#Neujahr2027'),caption.split('Jetzt')[0]+'…']) {
    assert.deepEqual(await run(preview),[]);
  }
  for (const post of [null,{...proof,isRepost:true},{...proof,mediaId:'18100000000000000'},
    {...proof,ownerUsername:'anderes_lokal'},{...proof,caption:caption.replace('#Wien','#wienfood')},
    {...proof,caption:caption+' Nicht in Wien.'},{...proof,caption:caption+' Nur in Graz.'},
    {...proof,caption:caption+' Abholung: 2026 Musterdorf.'},{...proof,caption:caption+' PLZ 2201.'}]) {
    assert.ok((await run('',post)).includes('nicht eindeutig in Wien'));
  }
  for (const place of [{postalCode:'2026'},{address:'Musterweg 1, 8010 Graz'}]) {
    assert.ok((await run('',proof,place)).includes('nicht eindeutig in Wien'));
  }
  for (const conflict of [caption.replace('100 €','110 €'),caption.replace('31.12.','30.12.'),
    caption+' Nur für Mitglieder.', '▪️ Gratis Kaffee bei Bestellung am 31.12.2026.']) {
    assert.match((await run(conflict)).join(' '),/Mehrfach-Roundup/);
  }
});

test('DCIP Bistro one original offer stays eligible across variant-formatted preview and Graph evidence', async () => {
  // Retained Meta Graph evidence for DgaaIoeiAls, published 2026-12-01 at 16:27:56 UTC.
  const original = 'Fresh out of the oven and officially in Vienna — celebrate the opening of DCIP Bistro with our 1+1 take-away special 🔥 Order any Neapolitan pizza for pick-up and get a second one _(of equal or lesser value)_ completely for free! Airy, crisp crust, rich toppings, and double the pleasure from the very first slice. How it works: • Call to order: +43 676 5912424 • Valid for take-away orders only through January 31, 2027 • Pick up at Hintschiggasse 1, 1100 Wien! Opening hours: Mon–Sun: 6:00 PM – 10:30 PM Tag who you’re sharing the second pizza with and call us to order! _Cannot be combined with other offers or discounts_ #dcipbistro #neapolitanpizza #pizzawien #deliveryvienna #viennafood';
  const base = { ...candidate('DgaaIoeiAls'), brand: 'DCIP Bistro', category: 'essen & trinken', type: 'bogo',
    distance: '1100 Wien', city: 'Wien', viennaVerified: true, sourcePublishedAt: '2026-12-01T16:27:56.000Z',
    sourcePublishedAtSource: 'instagram-graph-timestamp', validUntil: '2027-01-31', expires: '2027-01-31' };
  const ai = { ...base, id: 'instagram-ai-d0f02774b0df', source: 'Instagram AI Agent',
    title: '1+1 gratis: Neapolitanische Pizza zum Abholen', description: 'Zur Eröffnung beim DCIP Bistro eine neapolitanische Pizza zur Abholung bestellen. Die zweite Pizza ist gratis, wenn sie gleich viel oder weniger kostet. Gültig bis einschließlich 31. Januar 2027. Abholung in der Hintschiggasse 1, 1100 Wien. Nicht mit anderen Angeboten oder Rabatten kombinierbar.',
    evidence: { textSample: original.slice(0, 500) } };
  const meta = { ...base, id: 'meta-ig-18136682497774774', source: 'Instagram', originSource: 'Meta Instagram Hashtag API',
    title: original.slice(0, 137), description: original, caption: original, promotionEvidence: '1+1' };
  const normalPreview = async url => ({ ok: true, status: 200, finalUrl: url, dateHints: {}, contentHints: {
    title: 'DCIP Bistro auf Instagram: "' + original.replaceAll('_', '') + '"',
    description: 'dcipbistro: "' + original + '".',
  } });
  const stamp = new Date('2026-12-02T18:25:24Z');
  const result = await validateDealsForSlack([ai, meta], { now: stamp, inspectDealUrlHealth: normalPreview });
  assert.equal(result.allowedDeals.length, 2, JSON.stringify(result.results.map(row => row.decision.reasons)));
  assert(result.allowedDeals.every(row => row.validUntil.startsWith('2027-01-31')));
  const deduped = filterDuplicateDealsInRun(result.allowedDeals);
  assert.equal(deduped.removed, 1);
  assert.equal(deduped.deals.length, 1);
  assert.equal(deduped.deals[0].url, base.url);

  const actualRoundup = 'Zwei Angebote in Wien: • Gratis Kaffee im Café Alpha, 1010 Wien, am 03.12.2026. '
    + '• Gratis Pizza bei Bistro Beta, 1100 Wien, am 04.12.2026.';
  const separate = await validateDealsForSlack([{ ...ai, metaGraphCaption: actualRoundup }], { now: stamp, inspectDealUrlHealth: normalPreview });
  assert.equal(separate.allowedDeals.length, 0);
  assert(separate.results[0].decision.reasons.some(reason => reason.includes('Mehrfach-Roundup')));

  // The actual original does not exempt a conflicting public preview.
  const conflicting = await validateDealsForSlack([meta], { now: stamp, inspectDealUrlHealth: inspect(actualRoundup) });
  assert.equal(conflicting.allowedDeals.length, 0);
  assert(conflicting.results[0].decision.reasons.some(reason => reason.includes('Mehrfach-Roundup')));

  const datedBullet = '• Gratis Kaffee im Café Alpha, 1010 Wien, am 03.12.2026.';
  const repeatedInsideOriginal = await validateDealsForSlack([{
    ...meta, metaGraphCaption: `${datedBullet} ${datedBullet}`,
  }], { now: stamp, inspectDealUrlHealth: inspect('') });
  assert.equal(repeatedInsideOriginal.allowedDeals.length, 0);
  assert(repeatedInsideOriginal.results[0].decision.reasons.some(reason => reason.includes('Mehrfach-Roundup')));

  // Separate date-labelled bullets retain their meaning across evidence blocks.
  const spread = await validateDealsForSlack([{
    ...meta, title: datedBullet,
    description: '• Gratis Pizza bei Bistro Beta, 1100 Wien, am 03.12.2026.',
    caption: '',
  }], { now: stamp, inspectDealUrlHealth: inspect('') });
  assert.equal(spread.allowedDeals.length, 0);
  assert(spread.results[0].decision.reasons.some(reason => reason.includes('Mehrfach-Roundup')));
});
