import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInstagramLocalReview,formatInstagramLocalReview } from './instagram-local-review.mjs';

const now = new Date('2026-12-29T18:00:00Z');
const ago = hours => new Date(+now - hours*3600000).toISOString();
const shortcode = 'ABCde-123_X';
const url = 'https://www.instagram.com/reel/' + shortcode + '/';
const post = {
  sourcePublishedAt:ago(24), sourcePublishedAtSource:'instagram-graph-timestamp', verifiedAt:ago(2),
  ownerUsername:'local.merchant', sourceAccountType:'merchant', isRepost:false,
  graphAccepted:false, graphRejection:'missing-vienna-evidence', blockingReason:'',
  url, postKey:'instagram:' + shortcode, mediaId:'1000000099', caption:'Eintritt frei', ocrText:''
};
const input = (changes={}) => ({
  evidence:{ posts:[{...post,...changes}] },
  directory:{ accounts:[{ username:'@Local.Merchant', accountType:'merchant', verifiedVienna:false }] },
  feedback:{ events:[] }, pending:{ deals:[] }, live:{ deals:[] }
});
const review = changes => buildInstagramLocalReview(input(changes),now);

test('merchant watchlist prompts an open question without changing the Graph decision or inputs', () => {
  const data = input(), before = structuredClone(data);
  const report = buildInstagramLocalReview(data,now);
  assert.deepEqual(data,before);
  assert.deepEqual(report.rows,[{ url,kind:'free',publishedAt:ago(24),ageHours:24,requiresFreshProof:false }]);
  assert.match(formatInstagramLocalReview(report),/keine Freigabe/);
  assert.equal(report.counts.review,1);
});

test('ranking reuses the same threshold for product deals, pairs and conditional benefits', () => {
  for (const [caption,kind] of [
    ['Eintritt frei','free'], ['Pizza 2 für 1','pair'], ['1+1 Burger','pair'], ['50 % Rabatt auf Kaffee','discount'],
    ['30% Rabatt auf Tickets','discount'], ['Kids unter 6 erhalten ein Getränk gratis!','conditional'],
    ['Ein gratis Heißgetränk? Bei einer Bestellung ab 11 € mit der App.','conditional']
  ]) assert.equal(review({caption}).rows[0]?.kind,kind,caption);
  assert.equal(review({caption:'',ocrText:'1+1 Burger'}).rows[0]?.kind,'pair');
});

test('weak, capped, shipping-only and contradicted offers do not rise into the list', () => {
  for (const caption of ['Bis zu 50% Rabatt auf alles','2 für 1,99 €','29 % Rabatt','Gratis Versand für Pizza',
    'Sichere dir jetzt Gutscheine','Eintritt frei. Aktion beendet','Verlosung. 1+1 Burger','Gluten-free Pizza','3+1 Kaffee']) {
    assert.equal(review({caption}).counts.weakOrConflicting,1,caption);
  }
  assert.equal(review({ caption:'Pizza gratis',ocrText:'Ausverkauft' }).counts.weakOrConflicting,1);
  assert.equal(review({ caption:'Pizza',ocrText:'Gratis' }).counts.weakOrConflicting,1);
});

test('a foreign market in caption or OCR takes precedence over directory membership', () => {
  for (const restriction of ['At participating U.S. restaurants.', 'In participating restaurants in the US.',
    'US only', 'UK stores', 'Only in Germany', 'Nur in Deutschland', 'Nur in der Schweiz',
    'In teilnehmenden deutschen Filialen', 'Nur in Graz', 'Wien ausgenommen', 'Nicht gültig in Österreich',
    'Not valid in Austria', 'Ausgenommen #Wien', 'Nur in Berlin']) {
    for (const field of ['caption','ocrText']) {
      const report = review({[field]:'1+1 Pizza. '+restriction});
      assert.equal(report.counts.marketConflict,1,restriction);
      assert.equal(report.rows.length,0);
    }
  }
  assert.equal(review({caption:'1+1 Pizza in Deutschland und Österreich'}).counts.review,1);
});

test('only original merchant posts from directory with the exact rejection enter the count', () => {
  for (const changes of [{ownerUsername:'other'}, {ownerUsername:'local.merchant / other'},
    {graphAccepted:true},{graphAccepted:undefined},{sourceAccountType:'user'}, {graphRejection:'expired'}]) {
    assert.equal(review(changes).counts.localMerchant,0);
  }
  for (const changes of [{isRepost:true},{isRepost:null},{blockingReason:'other'},
    {url:'https://instagram.com.example/p/'+shortcode},{url:'https://instagram.com/p/ABCde-123_x'},
    {url:url+'other-path'},{url:'https://user@instagram.com/p/'+shortcode},{postKey:'instagram:another'}]) {
    assert.equal(review(changes).counts.invalid,1);
  }
  const duplicate = input();
  duplicate.evidence.posts.push({...post,graphAccepted:true});
  assert.equal(buildInstagramLocalReview(duplicate,now).counts.invalid,1);
});

test('cross-channel history, pending queue and live feed suppress the same source, not a different post by that account', () => {
  for (const [bucket,entries,example] of [['feedback','events',{postKey:post.postKey}],
    ['feedback','events',{dealId:'meta-ig-'+post.mediaId}],['pending','deals',{url:url.replace('/reel/','/p/')}],
    ['live','deals',{metaGraphMediaId:post.mediaId}], ['live','deals',{id:'meta-ig-'+post.mediaId}]]) {
    const data = input();
    data[bucket][entries].push(example);
    assert.equal(buildInstagramLocalReview(data,now).counts.known,1);
  }
  const data = input();
  data.feedback.events.push({...post,url:url.toLowerCase(),postKey:post.postKey.toLowerCase()});
  assert.equal(buildInstagramLocalReview(data,now).counts.review,1);
});

test('age uses the source timestamp rather than a later fetch, invalid or stale timestamps fail closed', () => {
  for (const hours of [71,72,168]) {
    const row = review({sourcePublishedAt:ago(hours)}).rows[0];
    assert.equal(row.ageHours,hours);
    assert.equal(row.requiresFreshProof,hours>=72);
  }
  assert.equal(review({sourcePublishedAt:ago(168.001)}).counts.olderThanWeek,1);
  for (const changes of [{sourcePublishedAt:'2026-02-31T14:00:00Z'},{sourcePublishedAt:ago(-5)},
    {verifiedAt:ago(25)},{sourcePublishedAtSource:'inferred'},{verifiedAt:ago(-1)}]) {
    assert.equal(review(changes).counts.invalid,1);
  }
});

test('only generated categories and validated canonical links are included, never raw metadata or tracking', () => {
  const report = review({url:url+'?tracking=private',caption:'Eintritt frei. @private [LINK](https://other.invalid) 555555555',
    comments:'private', ocrText:'otherprivate'});
  for (const text of [JSON.stringify(report),formatInstagramLocalReview(report)]) {
    assert.doesNotMatch(text,/private|tracking|other\.invalid|555555555|local\.merchant|1000000099|Eintritt frei/i);
    assert.ok(text.includes(url));
  }
});

test('an absent input is not mistaken for an empty queue', () => {
  for (const name of Object.keys(input())) assert.throws(() => buildInstagramLocalReview({...input(),[name]:null},now),/Unvollständige/);
});
