import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const code = html.slice(html.indexOf('function setCheckoutReturn('), html.indexOf('async function startStripeCheckout('));
assert.ok(code.includes('async function handleCheckoutReturn'));
assert.doesNotMatch(html, /\/api\/referrals\/claim\/complete/);
assert.match(html, /id="businessCtaURL"[^>]+maxlength="1000"/);
const elements = { checkoutReturnBanner: {}, checkoutReturnTitle: {}, checkoutReturnText: {}, checkoutRetry: {} };
const title = () => elements.checkoutReturnTitle.textContent;
const params = new URLSearchParams('checkout=cancel');
let reply, calls = 0, requested;
const run = vm.runInNewContext(code + '\nhandleCheckoutReturn', {
  document: { getElementById: id => elements[id] }, params, URL, AbortSignal,
  checkoutDefaults: {}, checkoutConfig: { checkoutStatusEndpoint: 'https://test.invalid/status' },
  fetch: async url => {
    calls++;
    requested = url;
    if (!reply) throw new Error('network');
    return Response.json(reply);
  },
});
await run();
assert.equal(title(), 'Checkout abgebrochen');
params.set('checkout', 'success');
await run();
assert.equal(title(), 'Zahlungsstatus offen');
assert.equal(elements.checkoutRetry.hidden, true);
assert.equal(calls, 0);
params.set('session_id', 'test+id');
const pending = run();
assert.equal(title(), 'Zahlung wird geprüft');
await pending;
assert.equal(title(), 'Zahlungsstatus offen');
assert.equal(elements.checkoutRetry.hidden, false);
assert.equal(new URL(requested).searchParams.get('session_id'), 'test+id');
for (const [status, paidAt, expected] of [
  ['awaiting_payment', null, 'Zahlungsstatus offen'],
  ['payment_failed', null, 'Zahlung fehlgeschlagen'],
  ['paid', 0, 'Zahlungsstatus offen'],
  ['merchant_submitted', null, 'Zahlungsstatus offen'],
  ['paid', 1234, 'Zahlung bestätigt'],
  ['merchant_submit_failed', 1234, 'Zahlung bestätigt, Einreichung offen'],
  ['merchant_submitted', 1234, 'Anzeige eingereicht'],
]) {
  reply = { ok: true, type: 'business', campaign: { status, paidAt } };
  await run();
  assert.equal(title(), expected);
}
assert.equal(elements.checkoutRetry.hidden, true);
reply.type = 'unknown';
await run();
assert.equal(title(), 'Zahlungsstatus offen');
console.log('Checkout status, retry and referral handoff passed');

const formCode = html.slice(html.indexOf('function collectBusinessCampaign('), html.indexOf('async function submitBusinessCheckout('));
const draft = { adPolicyAccepted:'on', restaurantName:'Shop', address:'Wien', dealTitle:'Ticket', description:'Rabatt',
  ctaURL:'https://shop.example/' + 'a'.repeat(979), contactEmail:'contact@example.org' };
const collect = vm.runInNewContext(formCode+'\ncollectBusinessCampaign', {
  URL, FormData: class { entries() { return Object.entries(draft); } },
});
const form = { elements:{ namedItem: () => null } };
assert.equal(draft.ctaURL.length, 1000);
assert.equal(collect(form).ctaURL, draft.ctaURL);
for (const [name, limit] of Object.entries({ restaurantName:90, dealTitle:110, address:140, description:360, dealPrice:40, oldPrice:40, ctaURL:1000 })) {
  const original=draft[name];
  draft[name]='x'.repeat(limit+1);
  assert.throws(() => collect(form), /höchstens/);
  draft[name]=original;
}
draft.ctaURL='https://invalid';
assert.throws(() => collect(form), /gültigen Link/);
