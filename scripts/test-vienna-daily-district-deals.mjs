import test from 'node:test';
import assert from 'node:assert/strict';
import { activeDealCounts } from '../scraper/vienna-district-deals.js';

const now = new Date('2026-12-30T12:00:00Z'); // Wednesday in Vienna
const zero = Array(24).fill(0);
const offer = (id, fields = {}) => ({id, title:'1+1 Pizza', type:'bogo', ...fields});
const pin = (code, dealIds, extra = {}) => ({
  address:'Platz 1, ' + code + ' Wien', dealIds, confidence:1, ...extra
});
const counts = (deals, locations, at = now) => activeDealCounts({deals}, {locations}, at);

test('all 23 districts are indexed by district number; shared branches count each ID once', () => {
  const locations = Array.from({length:23}, (_,i) => pin(1010 + i*10,['chain','absent']));
  locations.push(pin(1232,['chain','second','second']), pin(1230,['chain','second']));
  const deals = [offer('chain'), offer('second'), offer('second')];
  const before = structuredClone({deals,locations});
  assert.deepEqual(counts(deals,locations), [0,...Array(22).fill(1),2]);
  assert.deepEqual({deals,locations},before);
});

test('branch validity wins over a head office postcode; rejected pins do not assign a district', () => {
  const deals = [offer('a',{postalCode:'1010'}), offer('b',{postalCode:'1020'})];
  const place = {latitude:48.19,longitude:16.36,source:'reviewed'};
  const locations = [
    pin(1030,['a'],{validUntil:'2026-12-29'}), pin(1040,['a'],{validFrom:'2026-12-31'}),
    pin(1050,['a'],{...place,validFrom:'2026-12-30',validUntil:'2026-12-30'}),
    pin(1060,['b'],{confidence:0.2}), {address:'2334 Vösendorf',dealIds:['b']},
    pin(1070,['b'],{...place,latitude:47.1})
  ];
  assert.deepEqual(counts(deals,locations),zero.with(5,1));
});

test('missing map falls back to unambiguous addresses and postcodes, never promotion text', () => {
  const deals = [offer('a',{postalCode:'1090'}), offer('b',{address:'Ring 10, 1020 Wien'}),
    offer('c',{location:'1210 Vienna'}), offer('d',{postcode:1230}), offer('e',{postalCode:'1250'}),
    offer('f',{city:'Graz',postalCode:'1010'}), offer('g',{address:'1020 Wien',postalCode:'1030'}),
    offer('h',{description:'Nicht gültig in 1120 Wien',distance:'1100 Wien',location:'Wien'})];
  assert.deepEqual(activeDealCounts({deals},null,now),zero.with(2,1).with(9,1).with(21,1).with(23,1));
  assert.deepEqual(activeDealCounts(undefined,{},now),zero);
  assert.deepEqual(counts([null,{},offer('')],[null,{},pin(1120,'other')]),zero);
  assert.deepEqual(counts(deals,[],new Date(NaN)),zero);
});

test('flight, online-only, delivery and informational listings never supply a local deal', () => {
  const deals = [{flight:{}},{category:'flug'},{type:'info'},{onlineOnly:true},{title:'Nur online'},
    {description:'Nur für die Lieferung.'},{location:'Online'},{status:'expired'},{active:false},
    {validity:{status:'invalid'}},{title:'10 % bei Abholung im Online-Shop',address:'Platz 1, 1150 Wien'}]
    .map((fields,i)=>offer(String(i), fields));
  assert.deepEqual(counts(deals,[pin(1150,deals.map(d=>d.id))]),zero.with(15,1));
});

test('Vienna calendar days include the final day; exact timestamps, malformed and future dates are guarded', () => {
  const deals = [{validOn:'2026-12-30'},{validUntil:'2026-12-30'},
    {validFrom:'2026-12-31'},{validOn:'2027-01-03'},{validUntil:'2026-02-30'},
    {validity:{expiryDate:'2026-12-29'}},{expires:'2026-12-30T23:59:59.999Z',expiresPrecision:'day'},
    {expires:'2026-12-30T12:00:00Z',expiresPrecision:'minute'}].map((fields,i)=>offer(String(i),fields));
  const map = [pin(1010,deals.map(d=>d.id))];
  assert.deepEqual(counts(deals,map,new Date(+now-1)),zero.with(1,4));
  assert.deepEqual(counts(deals,map,now),zero.with(1,3));
  assert.deepEqual(counts(deals,map,new Date('2026-12-30T23:00:00Z')),zero.with(1,1));
  const timed = [offer('slot',{postalCode:1010, validFrom:'2026-12-30T13:00:00+01:00',
    validUntil:'2026-12-30T13:01:00+01:00'})];
  assert.deepEqual(counts(timed,[],new Date(+now-1)),zero);
  assert.deepEqual(counts(timed),zero.with(1,1));
  assert.deepEqual(counts(timed,[],new Date(+now+60000)),zero);
  const summer = [offer('summer',{postalCode:1170,validFrom:'2026-07-01'})];
  assert.deepEqual(counts(summer,[],new Date('2026-06-30T21:59:59Z')),zero);
  assert.deepEqual(counts(summer,[],new Date('2026-06-30T22:00:00Z')),zero.with(17,1));
});

test('unambiguous weekday and weekend constraints follow the local day', () => {
  const deals = ['Mittwochs Burger','Pizza donnerstags','Frühstück Fr–Sa','Mo–Fr ab 9 Uhr',
    'Montag bis Freitag','Am Wochenende','Ermäßigung am ersten Sonntag im Monat','Montag–Sonntag',
    'montags bis freitags']
    .map((title,i)=>offer(String(i),{title,postalCode:1020}));
  deals.push(offer('bowling',{description:'Dienstags zwei Stunden spielen.',postalCode:1020}));
  assert.deepEqual(counts(deals),zero.with(2,5));
  assert.deepEqual(counts(deals,[],new Date('2027-01-03T11:00:00Z')),zero.with(2,3));
  assert.deepEqual(counts(deals,[],new Date('2027-01-10T11:00:00Z')),zero.with(2,2));
});
