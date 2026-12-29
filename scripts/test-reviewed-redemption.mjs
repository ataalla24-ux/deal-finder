import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewedOffer } from './reviewed-redemption.mjs';

const approved={stage:'published',manualDecision:'approved'};
const restaurant={
  id:'g2-sfff19',brand:'Alleewirt',type:'bogo',title:'1+1 Schnitzel gratis mit Gutschein',
  url:'https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis',pipelineLifecycle:approved,
  validUntil:'2026-12-31',expires:'2026-12-31T23:59:59.999Z',
  description:'Zwei Schnitzelportionen zum Preis einer beim Alleewirt, Weingartenallee 22, 1220 Wien. Nur im Restaurant bis 31.12.2026; warme Küche bis 19:30 Uhr. Keine Kombination mit anderen Aktionen, keine Barauszahlung. Fleischsorte, Beilagen und fixer Preis nicht näher ausgewiesen. Original-Gutschein vor Bestellung zeigen, Smartphone auf Gutschein.at authentifizieren, Personalcode dort eingeben und Bestätigung vorzeigen. Kein öffentlicher Rabattcode.',
};

test('winter hours correct just the reviewed visit without reviving an expired coupon review',()=>{
  const corrected=reviewedOffer(Object.freeze(restaurant));
  assert.match(corrected.description,/18:30 Uhr/);
  assert.doesNotMatch(corrected.description,/19:30/);
  assert.match(corrected.description,/Silvesterparty/);
  assert.match(corrected.description,/Original-Gutschein/);
  assert.equal(corrected.redemption,undefined);
  assert.deepEqual({...corrected,description:restaurant.description},restaurant);
  assert.equal(reviewedOffer(corrected),corrected);
});

test('one offer, period or wording change invalidates the narrow correction',()=>{
  for (const change of [{brand:'Anderes Lokal'},{id:'other'},{validOn:'2026-12-31'},{expires:''},{validUntil:'2027-12-31'},
    {type:'gratis'},{title:'Neue Karte'},{url:restaurant.url+'?new=1'},{description:restaurant.description+' Andere Zeiten.'},
    {pipelineLifecycle:{stage:'published',manualDecision:'rejected'}},{pipelineLifecycle:null}]) {
    const row={...restaurant,...change};assert.equal(reviewedOffer(row),row);
  }
});

test('the two matching hotel headlines retain distinct redemption venues and review deadlines',()=>{
  for(const [id,brand,route,place] of [['1211412704780665','Palais Rudolf','palaisrudolf','Baroness Bar'],
    ['1179146878096387','Hotel Spittelberg','spittelberg','Bar und das Restaurant']]) {
    const title='20 % auf Hotelaufenthalte 2027 in Wien', url='https://www.facebook.com/ads/library/?id='+id;
    const d={id:'meta-ad-'+id,brand,url,title,type:'rabatt',pipelineLifecycle:approved,
      validUntil:'2027-01-31',expires:'2027-01-31T23:59:59.999Z',
      description:'Bis 31. Januar 2027 buchen und 20 % auf Hotelaufenthalte in Wien im Jahr 2027 sparen. Bei Direktbuchung gibt es zusätzlich ein Guthaben für das Restaurant.',
      redemption:{method:'external',sourceUrl:url,title,url:'https://www.miirohotels.com/'+route,
        details:'Buche bis 31.01.2027 und spare 20 % auf deinen Aufenthalt 2027 im '+brand+'. Bei Direktbuchung erhältst du zusätzlich 30 € Guthaben für '+(route==='palaisrudolf'?'die Baroness Bar.':'das Restaurant und die Bar.'),
        reviewUntil:'2027-01-31T23:00:00.000Z'}};
    const result=reviewedOffer(d);
    assert.ok(result.description.includes(place));
    assert.ok(result.description.includes('30 €'));
    assert.equal(result.redemption,d.redemption);
    const changed={...d,redemption:{...d.redemption,url:'https://example.test/'}};
    assert.equal(reviewedOffer(changed),changed);
  }
});
