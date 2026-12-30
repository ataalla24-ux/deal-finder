import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { load } from 'cheerio';

const read = file => readFileSync(new URL('../docs/' + file, import.meta.url), 'utf8');
const home = read('index.html');
const $ = load(home);
const code = home.slice(home.indexOf('function initBusinessDraft()'), home.indexOf('    initBusinessDraft();')) + '\ninitBusinessDraft();';
const report = read('deal-melden.js');
const origin = 'https://local.invalid';
assert.equal($('#businessDraftApply').attr('type'), 'button');
assert.equal($('#businessDraftImport[hidden]').length, 1);
assert.equal($('#business .package-button[data-business-plan]').length, 3);
assert.equal($('#business a[href="gratis-anzeige.html"]').length, 1);
assert.doesNotMatch(code + report, /innerHTML|sendBeacon|localStorage|sessionStorage|document\.cookie|startStripeCheckout|\.submit\(/);
assert.doesNotMatch(home, /Stripe Dashboard/);

function host(props = {}) {
  const events = new Map();
  return Object.assign({
    addEventListener(name, fn) { events.set(name, fn); },
    removeEventListener(name, fn) { if (fn === events.get(name)) events.delete(name); },
    dispatch(name, event) { return events.get(name)?.(event); },
    focus() {},
  }, props);
}
const scheduled = new Set();
const env = {
  URL, AbortController,
  setTimeout(fn) { scheduled.add(fn); return fn; },
  clearTimeout(fn) { scheduled.delete(fn); },
};
const sample = { id:'community:1234', title:'<img onerror=alert()> Pizza', brand:'Café am Platz', distance:'Wien',
  address:'Marktgasse 1, 1010 Wien', url:'https://example.invalid/angebot', expires:'2099-12-31',
  description:'Nur mittags', contactEmail:'private@example.invalid', adPolicyAccepted:'on' };
const drafts = JSON.parse(read('business-drafts.json'));
for (const [id, draft] of Object.entries(drafts)) {
  assert.match(draft.sourceHash, /^[a-f0-9]{64}$/, id);
  assert.ok(draft.description.trim().length && draft.description.length <= Number($('#businessDescription').attr('maxlength')), id);
}
async function business(query = '?anzeige=community%3A1234', deals = [sample], child = {}, copies = drafts) {
  const window = host({location:new URL('/' + query + '#business', origin), ...child});
  const fields = Object.fromEntries($('#businessCheckoutForm [name]').toArray().map(node => {
    const name = $(node).attr('name');
    return [name, host({ name, value:'', checked:false, maxLength:Number($(node).attr('maxlength') || 1000),
      labels:[{ textContent:$('label[for="' + node.attribs.id + '"]').text() }],
      setCustomValidity(message) { this.error = message; } })];
  }));
  const form = host({ elements: { namedItem:name => fields[name] } });
  const el = { businessCheckoutForm:form };
  const id = key => el[key] ||= host({ hidden:$('#' + key).is('[hidden]') });
  const calls = [];
  let done;
  const complete = new Promise(resolve => { done = resolve; });
  const pending = new Set();
  runInNewContext(code, { ...env, crypto:webcrypto, TextEncoder, params:new URLSearchParams(query), window, document:{getElementById:id},
    setTimeout(fn) { pending.add(fn); return env.setTimeout(fn); },
    clearTimeout(fn) { env.clearTimeout(fn); pending.delete(fn); if (!pending.size) done(); },
    fetch:async (url, opts) => {
      calls.push({url, opts});
      if (url === 'business-drafts.json') {
        if (copies === null) throw new Error('offline');
        return Response.json(copies);
      }
      assert.equal(url, 'deals-app.json');
      if (deals === null) throw new Error('offline');
      return Response.json({deals});
    } });
  if (calls.length) await complete;
  await new Promise(resolve => setImmediate(resolve));
  return { calls, fields, el, window, apply:() => id('businessDraftApply').dispatch('click') };
}
for (const query of ['', '?anzeige=../bad', '?anzeige=%0A', '?anzeige=', '?anzeige='+'x'.repeat(161),
    '?anzeige=ok&anzeige=bad', '?anzeige=ok&description=evil', '?entwurf=1', '?entwurf=0',
    '?anzeige=ok&%61nzeige=bad&utm_medium=feed', '?entwurf=1&anzeige=ok&igsh=abc',
    '?anzeige=ok&utm_code=bad', '?anzeige=ok&fbclid=1&plan=pro', '?anzeige=ok&price=0',
    '?anzeige=ok&checkout=success', '?anzeige=ok&adPolicyAccepted=on', '?anzeige=ok&ref=bad']) {
  const result = await business(query);
  assert.equal(result.calls.length, 0, query);
  assert.notEqual(result.el.businessDraftImport?.hidden, false, query);
}
for (const change of [{hidden:true}, {active:false}, {published:false}, {expired:true}, {pipelineLifecycle:{stage:'draft'}},
    {pipelineLifecycle:{manualDecision:'rejected'}}, {expires:'2000-01-01'}, {validUntil:'2000-01-01'},
    {validOn:'2000-01-01'}, {expires:'2099-02-31'}, {url:'http://example.invalid/'},
    {url:'https://user:pw@example.invalid/'}, {url:'data:text/html,test'}, {url:'javascript:void(0)'}, {brand:' '}]) {
  const result = await business(undefined, [{...sample, ...change}]);
  assert.equal(result.el.businessDraftImport.hidden, true, JSON.stringify(change));
}
for (const deals of [[], null, [{...sample,id:'other'}], [sample,sample]]) {
  const result = await business(undefined, deals);
  assert.equal(result.el.businessDraftImport.hidden, true);
}
const result = await business();
assert.equal(result.calls.length,1);
assert.equal(result.calls[0].url,'deals-app.json');
const {opts} = result.calls[0];
assert.equal(opts.credentials, 'omit');
assert.equal(opts.cache, 'no-store');
assert.equal(opts.redirect, 'error');
assert.equal(opts.referrerPolicy, 'no-referrer');
assert.ok(opts.signal instanceof AbortSignal);
assert.ok(result.el.businessDraftTitle.textContent.includes(sample.title));
assert.equal(result.fields.dealTitle.value,'');
result.fields.restaurantName.value='Meine Firma';
result.el.businessCheckoutForm.dispatch('input',{target:result.fields.address});
result.apply();
assert.equal(result.fields.restaurantName.value,'Meine Firma');
assert.equal(result.fields.address.value,'', 'Do not refill a user-cleared field');
assert.equal(result.fields.dealTitle.value,sample.title);
assert.equal(result.fields.ctaURL.value,sample.url);
assert.equal(result.fields.contactEmail.value,'');
assert.equal(result.fields.adPolicyAccepted.checked,false);
assert.match(result.fields.description.value,/31\.12\.2099/);
for (const tags of ['fbclid=1&igsh=x&igshid=y', 'utm_medium=social&utm_source=ig&utm_campaign=%26price%3D0',
    'UTM_Content=hi&utm_term=1&utm_id=12', 'gclid=x&wbraid=foo&gbraid=bar&msclkid=x&ttclid=a&dclid=b']) {
  const tracked = await business('?' + tags + '&anzeige=community%3A1234');
  assert.deepEqual(tracked.calls.map(x => x.url), ['deals-app.json']);
  tracked.apply();
  assert.equal(tracked.fields.ctaURL.value, sample.url);
  assert.equal(tracked.fields.description.value, result.fields.description.value);
  assert.equal(tracked.fields.contactEmail.value, '');
  assert.equal(tracked.fields.adPolicyAccepted.checked, false);
}
const original = {...sample, description:'a'.repeat(501) + ' Nur zur Abholung.'};
const source = JSON.stringify([original.id, original.brand, original.title, original.url, original.description,
  original.address, original.distance, original.location, original.validFrom, original.validUntil, original.validOn,
  original.expires, original.expiryEstimated, original.validityText, original.expiryDisplayText, original.redemption]);
const sourceHash = createHash('sha256').update(source).digest('hex');
const description = 'Nur zur Abholung bis 31.12.2099.';
const reviewed = { [sample.id]:{sourceHash, description} };
const short = await business(undefined,[original],{},reviewed);
assert.deepEqual(short.calls.map(x => x.url), ['deals-app.json','business-drafts.json']);
assert.equal(short.calls[1].opts.credentials,'omit');
assert.equal(short.calls[1].opts.referrerPolicy,'no-referrer');
assert.equal(short.fields.description.value,'');
short.apply();
assert.equal(short.fields.description.value,description);
assert.match(short.el.businessDescriptionCount.textContent, new RegExp(description.length + ' von 360'));
assert.ok(short.el.businessDetailsOriginal.textContent.includes(original.description));
assert.match(short.el.businessDetailsOriginal.textContent,/31\.12\.2099/);
const custom = await business(undefined,[original],{},reviewed);
custom.fields.description.value='Eigene Angaben';
custom.apply();
assert.equal(custom.fields.description.value,'Eigene Angaben');
for (const [change, copies] of [[{},null],[{},{}],[{expires:'2099-12-30'},reviewed],[{address:'Anderer Ort'},reviewed],
    [{description: original.description+' Ab 50 €.'},reviewed],[{redemption:{publicCode:'NEU'}},reviewed],
    [{},{[sample.id]:{sourceHash,description:'a'.repeat(361)}}]]) {
  const long = await business(undefined,[{...original,...change}],{},copies);
  long.apply();
  assert.equal(long.fields.description.value,'');
  assert.equal(long.fields.dealTitle.value,original.title);
  assert.equal(long.el.businessDetailsReview.open,true);
  assert.ok(long.el.businessDetailsOriginal.textContent.includes(change.description || original.description));
  assert.match(long.el.businessDraftStatus.textContent,/360/);
  const field = long.fields.description;
  field.selectionStart = field.selectionEnd = 0;
  let prevented = false;
  field.dispatch('paste',{clipboardData:{getData:()=>original.description},preventDefault(){prevented=true;}});
  assert.ok(prevented);
  field.value='Gekürzte Angabe';
  field.dispatch('input',{target:field});
  long.el.businessCheckoutForm.dispatch('input',{target:field});
  assert.ok(!field.error);
  assert.doesNotMatch(long.el.businessDraftStatus.textContent,/360/);
  assert.match(long.el.businessDescriptionCount.textContent,/15 von 360/);
}

async function editor(receipt) {
  const opened = [];
  const child = { location:new URL('/?entwurf=1#business',origin) };
  const parent = host({location:new URL('/deal-melden.html',origin),
    open(url,target) { opened.push({url,target}); return child; }});
  const input = {...sample, type:'bogo', repeat:'Jeden Dienstag'};
  const elements = Object.fromEntries(Object.entries(input).map(([key,value]) => [key, {value}]));
  const form = host({elements,reset(){}});
  const target = host({hidden:true});
  const preview = host();
  const ids = { 'offer-form':form, fields:host(), status:{}, 'business-option':target,
    'business-preview':preview, 'business-message':{} };
  runInNewContext(report, {...env, window:parent, document:{getElementById:key=>ids[key]},
    fetch:async url => Response.json(url === 'push-config.json'
      ? {referralEnabled:true,referralApiBase:origin} : receipt) });
  await form.dispatch('submit',{preventDefault(){}});
  assert.equal(opened.length,0);
  return {parent,child,opened,target,preview,ids};
}
for (const receipt of [{ok:false},{ok:true},{ok:'false',submission:{id:'bad'}},{ok:true,submission:{id:' '}},{ok:true,alreadyQueued:true,submission:{id:'dup'}}]) {
  const x = await editor(receipt);
  assert.equal(x.target.hidden,true);
  x.preview.dispatch('click');
  assert.equal(x.opened.length,0);
}
const x = await editor({ok:true,submission:{id:'saved'}});
assert.equal(x.target.hidden,false);
x.preview.dispatch('click');
assert.deepEqual(x.opened,[{url:origin+'/?entwurf=1#business',target:'_blank'}]);
const posted = [];
const ready = { data:'ff-draft-ready-v1', origin, source:x.child };
x.child.postMessage = (data,to) => posted.push({data,to});
x.parent.dispatch('message',{...ready,origin:'https://other.invalid'});
x.parent.dispatch('message',{...ready,source:{}});
assert.equal(posted.length,0);
x.parent.postMessage = (data,to) => {
  assert.equal(to,origin);
  x.parent.dispatch('message',{...ready,data});
  x.parent.dispatch('message',{...ready,data});
};
const received = await business('?entwurf=1',[],{opener:x.parent});
assert.equal(posted.length,1);
assert.equal(posted[0].to,origin);
assert.deepEqual(Object.keys(posted[0].data.offer).sort(),['brand','description','distance','expires','title','url']);
const payload = { data:posted[0].data, origin, source:x.parent };
received.window.dispatch('message',{ ...payload, origin:'https://other.invalid' });
received.window.dispatch('message',{ ...payload, source:{} });
assert.equal(received.el.businessDraftImport,undefined);
received.window.dispatch('message',payload);
assert.equal(received.window.opener,null);
assert.equal(received.calls.length,0);
assert.equal(received.fields.restaurantName.value,'');
received.apply();
assert.match(received.fields.description.value,/Jeden Dienstag/);
assert.match(received.fields.description.value,/31\.12\.2099/);
assert.equal(received.fields.contactEmail.value,'');
assert.equal(received.fields.adPolicyAccepted.checked,false);
const stale = await editor({ok:true,submission:{id:'saved'}});
stale.preview.dispatch('click');
for (const fire of [...scheduled]) fire();
stale.child.postMessage = () => assert.fail('Expired transfer');
stale.parent.dispatch('message',{...ready,source:stale.child});
assert.equal(scheduled.size,0);
console.log('Business draft PASS: public feed, expiry, safe links, opt-in, limits, receipt and one-time same-origin handoff.');
