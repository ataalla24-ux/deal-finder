import test from 'node:test';
import assert from 'node:assert/strict';
import {extractMerchantOfferCandidates,readMerchantHomeOffer} from '../scraper/merchant-offer-discovery.js';
import {validateApprovalCandidates} from '../scraper/slack-approve.js';
const now=new Date('2026-12-16T17:00:00Z');
const url='https://www.napoleon.wien/';
const merchant={website:url,name:'Napoleon',sourceUrl:url,observedAt:now.toISOString()};
const text='Im Querfeld Bonusclub können Sie Punkte sammeln und diese für attraktive Vorteile einlösen – und das nicht nur bei uns im Gasthaus Napoleon, sondern in allen Standorten der Familie Querfeld. Jetzt downloaden und gratis Kaffee genießen!';
const body='<section><p>'+text+'</p></section><footer><p>Kagraner Platz 33, 1220 Wien<br><a href="mailto:info@napoleon.wien">Mail</a></p></footer>';
const [source]=extractMerchantOfferCandidates(body,{url,merchant,pageKind:'homepage'},now);
const card={...source,expiryKind:'recurring',expires:'Siehe Originalangebot',pipelineLifecycle:{manualDecision:'approved'}};
const label='<p class="brlbs-cmpnt-cb-description">Sie müssen den Inhalt von <strong>hCaptcha</strong> laden, um das Formular abzuschicken. Bitte beachten Sie, dass dabei Daten mit Drittanbietern geteilt werden.</p>';
test('single premises and exact live text required',()=>{
 assert.equal(readMerchantHomeOffer(body,url,now)?.length,1);
 for(const page of [body.replace('Kaffee','Bier'),body.replace('33,','34,'),body.replace('<section>','<section hidden>'),body+body,body.replace('</section>','Beendet</section>'),body.replace('info@','other@')])
   assert.equal(readMerchantHomeOffer(page,url,now).length,0);
 assert.equal(readMerchantHomeOffer(body,url+'x',now),undefined);
});
test('retains the original URL check, rejects challenges and changed text',async t=>{
 let html=body+label;
 const mock=t.mock.method(globalThis,'fetch',async target=>{
   assert.equal(target,url);
   return new Response(html,{headers:{'content-type':'text/html'}});
 });
 const validate=async candidate=>(await validateApprovalCandidates([candidate],{now,existingDeals:[],requireMap:false,preflight:true})).results[0];
 const ok=await validate(card);
 assert.deepEqual(ok.decision.reasons,[]);
 assert.equal(ok.deal.address,'Kagraner Platz 33, 1220 Wien');
 assert.equal(mock.mock.callCount(),1);
 for(const changed of [{...card,description:text+' Zusätzlich 50% Rabatt'}, {...card,editedInSlack:true}, {...card,evidence:{...card.evidence,contentHash:'wrong'}}])
   assert.equal((await validate(changed)).decision.allowed,false);
 for(html of [body+label+'captcha',body+'checking your browser',body.replace(text,'Beendet'),body.replace('1220','1120')])
   assert.equal((await validate(card)).decision.allowed,false);
});
