import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CARRIER_SOURCES } from '../scraper/carrier-benefits.js';
import { runMemberBenefitsScraper } from '../scraper/member-benefits-scraper.js';
import { verifyViennaFoodBenefit } from '../scraper/vienna-food-benefits.js';
import { actorInput, runBoundedActor } from '../scraper/apify-food-discovery.js';
import { discoverySources, earlyPostRejection } from '../scraper/apify-food-discovery-policy.js';
import { buildShardedActorInput, collectDirectPostSeedUrls, normalizeApifyItem } from '../scraper/import-apify-instagram-deals.js';
import { discoverProfileCandidates } from '../scraper/instagram-ai-agent.js';
import { instagramFoodSourceDecision } from '../scraper/instagram-food-source-policy.js';
import { buildConfig, normalizeGraphMediaItem, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';

const club = {
  id: 'benefit-vienna-food-noodle-king', source: 'Vorteilsclub der Stadt Wien',
  originSource: 'vienna-food-benefits', url: 'https://vorteilsclub.wien.at/meine-vorteile/noodle-king',
};
const memberUrls = ['https://www.wienerlinien.at/wienmobil-vorteilswelt', 'https://www.oeamtc.at/vorteilspartner'];

test('ordinary member benefits still fetch WienMobil, ÖAMTC and carrier sources without a City Club request', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'member-benefits-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const docs = path.join(root, 'docs');
  fs.mkdirSync(docs);
  const old = path.join(docs, 'deals-pending-member-benefits.json');
  fs.writeFileSync(old, JSON.stringify({ deals: [club] }));
  const memberCalls = [];
  const carrierCalls = [];
  const result = await runMemberBenefitsScraper({
    root, scope: 'all', carrierPausePath: path.join(docs, 'carrier-benefit-pause.json'),
    async fetchPage(url) {
      memberCalls.push(url);
      return '<h2>Kinowelt</h2><p>20 % Rabatt auf alle Kinotickets für Mitglieder.</p>';
    },
    async fetchCarrierPage(url) {
      carrierCalls.push(url);
      return { html: '<html></html>', finalUrl: url };
    },
  });
  assert.deepEqual(memberCalls, memberUrls);
  assert.ok(CARRIER_SOURCES.every(source => carrierCalls.includes(source.url)));
  assert.equal(carrierCalls.some(url => new URL(url).hostname.includes('vorteilsclub.wien.at')), false);
  assert.deepEqual(new Set(result.deals.map(deal => deal.source)), new Set(['WienMobil Vorteilswelt', 'ÖAMTC Vorteilspartner']));
  assert.equal(result.sources.some(source => source.url === club.url || source.key === 'vorteilsclub-wien'), false);
  assert.deepEqual(result.viennaFoodReport, {
    status: 'disabled', reason: 'vienna-vorteilsclub', requests: 0, discovered: 0, checked: 0,
    accepted: 0, limited: false, rejected: [], errors: [], retryAt: '',
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(old, 'utf8')), result);
});

test('direct legacy verifier rejects saved City Club deals without a page read', async () => {
  let requests = 0;
  const fetchPage = async () => { requests++; throw new Error('unexpected network request'); };
  assert.deepEqual(await verifyViennaFoodBenefit(club, { fetchPage }), { ok: false, reason: 'vienna-vorteilsclub' });
  assert.equal(await verifyViennaFoodBenefit({ source: 'WienMobil Vorteilswelt', url: memberUrls[0] }, { fetchPage }), null);
  assert.equal(requests, 0);
});

const clubUsername = 'vorteilsclub.wien';
const clubProfile = { username: clubUsername, category: 'food', priority: 999, viennaVerified: true, approvedFoodSource: true };
const clubPost = { ownerUsername: clubUsername, url: 'https://www.instagram.com/reel/ClubOffer/', caption: 'Heute 1+1 Pizza gratis in Wien.' };

test('existing verified Instagram account records cause no Club profile request in AI or Meta', async t => {
  let browserLaunches = 0;
  assert.equal(instagramFoodSourceDecision(clubProfile).allowed, false);
  assert.equal(instagramFoodSourceDecision({ username: 'foodora.at' }).allowed, true);
  const profileResult = await discoverProfileCandidates([clubProfile], new Map(), {
    enabled: true,
    browserType: { async launch() { browserLaunches++; throw new Error('unexpected launch'); } },
  });
  assert.equal(profileResult.accountsVisited, 0);
  assert.equal(browserLaunches, 0);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-club-offline-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const file = (name, data) => {
    const target = path.join(root, name);
    fs.writeFileSync(target, JSON.stringify(data));
    return target;
  };
  const cafe = { username: 'cafe.wien', category: 'food', priority: 10, accountType: 'merchant' };
  const now = new Date('2026-12-10T12:00:00Z');
  const config = {
    ...buildConfig({}, now), instagramAccessToken: 'FAKE', instagramUserId: '123', hashtags: [],
    maxGraphRequests: 3, maxAccountsPerRun: 3, maxRetries: 0, enableAdLibrary: false,
    mediaOcrEnabled: false, mediaLlmEnabled: false, mediaVisionEnabled: false,
    statePath: file('state.json', { discoveredAccounts: { [clubUsername]: clubProfile } }),
    outputPath: path.join(root, 'pending.json'), reportPath: path.join(root, 'report.json'),
  };
  const requests = [];
  const result = await runMetaInstagramCollector({
    now, config, env: {}, write: false,
    paths: {
      watchlistPath: file('watch.json', { accounts: [clubProfile, cafe] }),
      registryPath: file('registry.json', { accounts: [clubProfile] }),
      candidatePaths: [],
    },
    async fetchImpl(value) {
      const field = new URL(value).searchParams.get('fields') || '';
      const username = field.match(/username\(([^)]+)\)/)?.[1];
      requests.push(username);
      return Response.json({ business_discovery: { username, media: { data: [] } } });
    },
  });
  assert.equal(result.shouldFail, false);
  assert.deepEqual(requests, [cafe.username]);
  assert.equal(normalizeGraphMediaItem({ username: clubUsername, permalink: clubPost.url, caption: clubPost.caption },
    { sourceType: 'hashtag' }, config, now).rejection, 'vienna-vorteilsclub');
});

test('both Apify collectors exclude the Club from profile, direct-original and cached post inputs', async () => {
  const cafe = { username: 'cafe.wien', category: 'food', note: 'Wiener Café mit Kaffee', priority: 20 };
  const watchlist = { accounts: [clubProfile, cafe] };
  const profile = { kind: 'profile', username: clubUsername, key: 'profile:vorteilsclub.wien',
    url: 'https://www.instagram.com/vorteilsclub.wien/', verifiedMerchant: true };
  const sources = discoverySources(watchlist).filter(source => source.kind === 'profile');
  assert.deepEqual(actorInput(sources).directUrls, ['https://www.instagram.com/cafe.wien/']);
  let providerCalls = 0;
  const unexpected = async () => { providerCalls++; throw new Error('unexpected provider call'); };
  await assert.rejects(runBoundedActor({ preflight: unexpected, request: unexpected }, [profile], { purpose: 'profile-test' }),
    { message: 'vienna-vorteilsclub' });
  assert.equal(providerCalls, 0);
  const sharded = buildShardedActorInput({ seedAccounts: [clubUsername, cafe.username] }, { watchlist, shardCount: 1 });
  assert.deepEqual(sharded.input.seedAccounts, [cafe.username]);
  const cafePost = { url: 'https://www.instagram.com/reel/CafeOffer/', ownerUsername: cafe.username };
  assert.deepEqual(collectDirectPostSeedUrls({ output: { deals: [clubPost, cafePost] } }), [cafePost.url]);
  assert.equal(earlyPostRejection(clubPost), 'vienna-vorteilsclub');
  assert.equal(normalizeApifyItem(clubPost).rejectReason, 'vienna-vorteilsclub');
});

test('persisted merchant directory cannot schedule City Club robots or offer reads', async () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const cafe = 'https://cafe.example/';
  const directory = {
    generatedAt: now.toISOString(),
    merchants: [
      { name: 'Vorteilsclub der Stadt Wien', website: club.url, observedAt: now.toISOString() },
      { name: 'Test Café', website: cafe, observedAt: now.toISOString() },
    ],
  };
  const fetched = [];
  const result = await runDiscovery({
    now, curatedPages: [], wait: async () => {}, save() {},
    read(file, fallback) { return file.endsWith('/vienna-merchant-directory.json') ? directory : fallback; },
    async fetchImpl() { throw new Error('unexpected directory request'); },
    async fetchPage(url) {
      fetched.push(url);
      return { status: 200, headers: { 'content-type': 'text/html' }, finalUrl: url, body: url.endsWith('/robots.txt')
        ? 'User-agent: *\nDisallow:' : '<h1>Test Café</h1>' };
    },
  });
  assert.deepEqual(fetched, [new URL('/robots.txt', cafe).href, cafe]);
  assert.equal(result.successfulPages, 1);
});
