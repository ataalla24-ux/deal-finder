import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { load } from 'cheerio';

const html = fs.readFileSync(new URL('../docs/gratis-anzeige.html', import.meta.url), 'utf8');
const script = fs.readFileSync(new URL('../docs/gratis-anzeige.js', import.meta.url), 'utf8');
const $ = load(html);
assert.equal($('h1').length, 1);
assert.match($('meta[name="robots"]').attr('content'), /noindex/);
assert.equal($('link[rel="canonical"]').attr('href'), 'https://freefinder.at/gratis-anzeige.html');
assert.equal($('#promo-code').val(), 'SPOTLIGHTGRATIS');
assert.ok($('#promo-code').is('[readonly]'));
assert.equal($('#iphone-store').attr('href'), 'https://apps.apple.com/app/id6758958213');
assert.equal($('#android-store').attr('href'), 'https://play.google.com/store/apps/details?id=com.stefanataalla.freefinderwien');
assert.match($('.instructions').text(), /Menü → Business-Anzeigen/);
assert.match($('.instructions').text(), /Ohne Abo weiter/);
assert.match($('.instructions').text(), /0 €/);
assert.match($('.conditions').text(), /in der App/);
assert.equal($('form').length, 0, 'The guide must not accept or activate an advertisement');
assert.equal($('a[href*="business-promo.html"]').length, 0, 'Do not route the card back to web redemption');
assert.equal($('script[src]').length, 1, 'No additional analytics, API clients or trackers');
assert.doesNotMatch(script, /fetch\s*\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|\.redeem|\/api\//);
for (const [mode, expected] of [['success', /Code kopiert/], ['denied', /Kopieren nicht erlaubt/], ['unsupported', /manuell kopieren/]]) {
  const handlers = new Map();
  const copies = [];
  const input = { value: 'SPOTLIGHTGRATIS' };
  const status = { textContent: '' };
  const button = { addEventListener: (event, handler) => handlers.set(event, handler) };
  const elements = { 'copy-code': button, 'promo-code': input, 'copy-status': status };
  const navigator = mode === 'unsupported' ? {} : { clipboard: { writeText: async value => {
    if (mode === 'denied') throw new Error('Clipboard blocked');
    copies.push(value);
  } } };
  vm.runInNewContext(script, { navigator, document: { getElementById: id => elements[id] } });
  assert.equal(copies.length, 0, 'Do not modify the clipboard without a user click');
  await handlers.get('click')();
  assert.match(status.textContent, expected);
  assert.deepEqual(copies, mode === 'success' ? ['SPOTLIGHTGRATIS'] : []);
}
console.log('Business app guide: app-only routing, offer wording, no web submission and 3 clipboard cases PASS.');

const home = load(fs.readFileSync(new URL('../docs/index.html',import.meta.url),'utf8'));
const link = home('#business a[href="deal-melden.html"]');
assert.equal(link.text(),'Deal kostenlos melden');
assert.equal(link.attr('data-business-plan'),undefined);
const page = load(fs.readFileSync(new URL('../docs/deal-melden.html',import.meta.url),'utf8'));
assert.equal(page('form').length,1);
assert.ok(page('fieldset').is('[disabled]'));
assert.equal(page('form').attr('method'),'post');
assert.ok(page('a[href^="privacy.html"]').length);
for (const name of ['brand','title','distance','url','type','description']) assert.ok(page('[name='+name+']').is('[required]'));
const code = fs.readFileSync(new URL('../docs/deal-melden.js',import.meta.url),'utf8');
assert.doesNotMatch(code,/checkout|stripe|localStorage|sessionStorage|\.innerHTML|sendBeacon/i);
const sample = {brand:'Testlokal',title:'1+1 Pizza',url:'https://example.invalid/deal',type:'bogo',
  description:'Nur vor Ort',distance:'1010 Wien',expires:'',repeat:'Jeden Dienstag'};
function editor(result={},overrides={}) {
  const elements=Object.fromEntries(Object.entries({...sample,...overrides}).map(([name,value])=>[name,{value,focus(){}}]));
  const calls=[];
  let submit,resets=0;
  const form={elements,reset(){resets++;},addEventListener(key,handler){assert.equal(key,'submit');submit=handler;}};
  const fields={disabled:true}, status={};
  const document={getElementById:id=>({'offer-form':form,fields,status})[id]};
  const fetch=async (url,options)=>{
    calls.push({url,options});
    if (url==='push-config.json') return Response.json({referralApiBase:'https://api.example.invalid',referralEnabled:true});
    return Response.json(result,{status:result.status || 200});
  };
  vm.runInNewContext(code,{document,fetch,AbortController,setTimeout,clearTimeout,URL});
  assert.equal(fields.disabled,false);
  assert.equal(calls.length,0);
  return {send:()=>submit({preventDefault(){}}),calls,fields,status,resets:()=>resets};
}
const good=editor({ok:true,status:201,submission:{id:'saved'}});
await Promise.all([good.send(),good.send()]);
assert.equal(good.resets(),1);
assert.equal(good.calls.length,2,'one config read and one submission, including double tap');
const {url,options}=good.calls[1];
assert.equal(url,'https://api.example.invalid/api/deals/submissions');
assert.equal(options.method,'POST');
assert.equal(options.redirect,'error');
assert.equal(options.credentials,'omit');
const saved=JSON.parse(options.body);
assert.match(saved.description,/Jeden Dienstag/);
assert.equal(saved.submittedFrom,'merchant-editorial-web');
assert.equal(saved.campaignId,undefined);
assert.match(good.status.textContent,/Prüfung eingegangen/);
for (const [result,message] of [[{ok:true,alreadyQueued:true},/bereits/],[{status:429},/Zu viele/],
    [{ok:false,status:500},/nicht bestätigt/],[{ok:true},/nicht bestätigt/]]) {
  const f=editor(result);
  await f.send();
  assert.match(f.status.textContent,message);
  assert.equal(f.fields.disabled,false);
  assert.equal(f.resets(),0);
}
for (const change of [{title:' '},{url:'http://example.invalid'},{url:'https://me:password@example.invalid'},{expires:'2000-01-01'}]) {
  const f=editor({},change);
  await f.send();
  assert.equal(f.calls.length,0);
}
console.log('Free merchant tip: private Community endpoint, no booking, no double submit, no confirmation without receipt PASS.');
