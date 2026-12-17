import { tikTokAccessRefusal } from './tiktok-browser-search.js';
import { tikTokRetryAt } from './tiktok-search-discovery.js';
import { retryAfterAt } from './source-http-policy.js';
import { collectPreviewGrid, PREVIEW_LIMIT, PREVIEW_QUERIES } from './tiktok-preview-cards.js';
import { rankTikTokPreviews } from './tiktok-preview-ranking.js';

const ORIGIN = 'https://www.tiktok.com';
const VIDEO_PATH = /^\/@([a-z0-9._-]{2,40})\/video\/(\d{8,30})\/?$/i;
const SEARCH_PATH = /^\/search\/?$/;
const VIDEO_SEARCH_PATH = /^\/search\/video\/?$/;
const SEARCH_RESULT_PATH = /^\/api\/search\/(?:general|item)\/full\/?$/;
const MAX_QUERIES = 8;
const MAX_POSTS = 20;
const REQUEST_SPACING_MS = 1500;

// Keep only ranked public URLs from completed grids. No preview text or
// inferred date is carried into a later run or used as offer evidence.
export function pendingTikTokOriginals(rows, now, resumeAfter) {
  // An access pause may outlast the normal URL cache. Keep links available
  // for the next scheduled checks only, never re-date or trust old content.
  const day = 86400000;
  const resumed = Date.parse(resumeAfter);
  const recentResume = resumed <= +now && +now - resumed < day;
  const allowed = new Map();
  for (const row of Array.isArray(rows) ? rows.slice(0, 32) : []) {
    const match = typeof row?.url === 'string'
      && /^https:\/\/www\.tiktok\.com\/@([\w.-]{2,40})\/video\/([1-9]\d{15,21})$/.exec(row.url);
    if (!match || match[0] !== row.url || match[1].includes('..') || match[1].endsWith('.')
      || /^(?:freefinder(?:at|wien)?|.*vorteilsclub.*)$/i.test(match[1].replace(/[._-]/g, ''))
      || !Number.isSafeInteger(row.at) || row.at > +now) continue;
    const lifetime = recentResume && row.at <= resumed && resumed - row.at <= 2*day ? 2*day : day;
    if (+now - row.at >= lifetime) continue;
    if (!allowed.has(match[2])) allowed.set(match[2], { url: row.url, at: row.at });
  }
  return [...allowed.values()].slice(0, 16);
}

function tiktokUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin === ORIGIN && !url.username && !url.password) return url;
  } catch { /* An unrecognized page URL is not evidence. */ }
  return null;
}

function visibleAccountNavigation() {
  const visible = element => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const textOf = element => (element.getAttribute('aria-label') || element.textContent || '').trim();
  const loginText = /^(?:anmelden|bei tiktok anmelden|log in|log in to tiktok)$/i;
  const navigation = 'nav, aside, header, [role="navigation"], [role="banner"]';
  const profileNavigation = 'a[data-e2e="nav-profile"]';
  const controls = [...document.querySelectorAll('a, button, [role="button"], [role="link"]')]
    .filter(element => visible(element) && (element.closest(navigation) || element.matches(profileNavigation)));
  if (controls.some(element => loginText.test(textOf(element)))
      || [...document.querySelectorAll('h1,h2,[role="heading"],[role="dialog"]')]
        .some(element => visible(element) && loginText.test(textOf(element)))
      || [...document.querySelectorAll('[data-e2e="top-login-button"]')].some(visible)) return false;

  const ownProfileLink = controls.some(element => {
    if (!/^(?:profil|mein profil|profile|my profile|your profile)$/i.test(textOf(element))) return false;
    try {
      const url = new URL(element.getAttribute('href'), location.href);
      return url.origin === location.origin && /^\/@[a-z0-9._-]{2,40}\/?$/i.test(url.pathname);
    } catch { return false; }
  });
  const accountAvatar = [...document.querySelectorAll('[data-e2e="profile-icon"], [data-e2e="top-avatar"]')]
    .some(element => visible(element) && element.closest(navigation));
  return ownProfileLink || accountAvatar;
}

export async function detectSignedInTikTok(page) {
  try {
    if (!tiktokUrl(page.url()) || await tikTokAccessRefusal(page)) return false;
    return await page.evaluate(visibleAccountNavigation);
  } catch { return false; }
}

async function visibleVideoLinks(page, keyword, limit, timeoutMs) {
  // Poll the existing document for hydrated cards before reading it. No scroll,
  // private endpoint request or subsequent page navigation is needed here.
  await page.waitForFunction(({ keyword, videoSource }) => {
    const url = new URL(location.href);
    if (url.searchParams.get('q') !== keyword) return false;
    const videoPath = new RegExp(videoSource, 'i');
    return [...document.querySelectorAll('main a[href], [role="main"] a[href]')].some(link => {
      try {
        const target = new URL(link.href);
        return target.origin === location.origin && videoPath.test(target.pathname)
          && link.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      } catch { return false; }
    });
  }, { keyword, videoSource: VIDEO_PATH.source }, { timeout: timeoutMs }).catch(() => {});
  return page.evaluate(({ origin, keyword, limit, videoSource }) => {
    const pageUrl = new URL(location.href);
    const queries = pageUrl.searchParams.getAll('q');
    if (pageUrl.origin !== origin || !/^\/search\/?$/.test(pageUrl.pathname)
        || queries.length !== 1 || queries[0] !== keyword) return [];
    const byId = new Map();
    const videoPath = new RegExp(videoSource, 'i');
    for (const link of document.querySelectorAll('main a[href], [role="main"] a[href]')) {
      if (!link.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      let url;
      try { url = new URL(link.href); } catch { continue; }
      if (url.origin !== origin || url.username || url.password) continue;
      const match = url.pathname.match(videoPath);
      if (match && !byId.has(match[2])) byId.set(match[2], origin + '/@' + match[1] + '/video/' + match[2]);
      if (byId.size === limit) break;
    }
    return [...byId.values()];
  }, { origin: ORIGIN, keyword, limit, videoSource: VIDEO_PATH.source });
}

export async function readPublicTikTokOriginal(page, url, { includeMedia = false } = {}) {
  const expected = tiktokUrl(url);
  const identity = expected?.pathname.match(VIDEO_PATH);
  const path = expected?.pathname.replace(/\/$/, '');
  if (!identity || tiktokUrl(page.url())?.pathname.replace(/\/$/, '') !== path) return null;
  const item = await page.evaluate(({ origin, path, handle, id, includeMedia }) => {
    if (location.origin !== origin || location.pathname.replace(/\/$/, '') !== path) return null;
    const validCaption = value => typeof value === 'string' && value.trim() && value.length <= 12_000;
    const mediaUrl = value => {
      const raw = Array.isArray(value) ? value[0] : value;
      if (typeof raw !== 'string' || raw.length > 2500) return '';
      try {
        const url = new URL(raw);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
      } catch { return ''; }
    };
    const read = name => {
      const node = document.getElementById(name);
      if (!node) return null;
      const text = node.textContent;
      if (text && text.length <= 2_500_000) {
        try { return JSON.parse(text); } catch { /* An unavailable item cannot authorize a public preview. */ }
      }
      if (includeMedia) throw new Error('Unreadable TikTok post metadata');
      return null;
    };
    let details, module;
    try {
      details = read('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.__DEFAULT_SCOPE__?.['webapp.video-detail'];
      module = read('SIGI_STATE')?.ItemModule;
    } catch { return null; }
    if (details?.statusCode != null && Number(details.statusCode) !== 0) return null;
    const select = item => {
      const owner = typeof item?.author === 'string' ? item.author : item?.author?.uniqueId;
      return typeof item?.id === 'string' && item.id === id && typeof owner === 'string'
        && owner.toLowerCase() === handle.toLowerCase();
    };
    const originals = [details?.itemInfo?.itemStruct, module?.[id]].filter(Boolean);
    const records = originals.filter(select);
    const restricted = item => {
      const flag = value => value === true || value === 'true' || value === 1 || value === '1';
      const itemFlags = ['privateItem', 'isPrivate', 'secret', 'friendOnly', 'friendsOnly',
        'isFriendsOnly', 'followersOnly', 'followerOnly', 'isFollowersOnly', 'onlyFriends'];
      const authorFlags = ['privateAccount', 'isPrivate', 'secret'];
      return itemFlags.some(key => flag(item[key])) || authorFlags.some(key => flag(item.author?.[key]))
        || (item.privacyLevel != null && item.privacyLevel !== 'PUBLIC_TO_EVERYONE');
    };
    if (records.some(restricted) || (includeMedia && originals.length !== records.length)) return null;
    const post = records.find(item => item.privateItem === false || item.privacyLevel === 'PUBLIC_TO_EVERYONE');
    if (post && validCaption(post.desc)) {
      return { caption: post.desc, createTime: post.createTime, ...(includeMedia && {
        mediaUrl: mediaUrl(post.video?.playAddr) || mediaUrl(post.video?.downloadAddr),
        thumbnailUrl: mediaUrl(post.video?.originCover) || mediaUrl(post.video?.cover) || mediaUrl(post.video?.dynamicCover),
      }) };
    }

    // An original with unresolved identity, privacy, or copy may never be replaced
    // by a recommendation, a preview card, or even another description of the page.
    if (!includeMedia || details != null || module != null) return null;
    const exactUrl = value => {
      try {
        const url = new URL(value);
        return url.origin === origin && !url.username && !url.password && url.pathname.replace(/\/$/, '') === path;
      } catch { return false; }
    };
    const head = document.head;
    const meta = selector => head?.querySelector(selector)?.content || '';
    const pageIds = Array.from(head?.querySelectorAll('link[rel~="canonical"],meta[property="og:url"]') || [],
      element => element.getAttribute('href') || element.getAttribute('content') || '');
    if (pageIds.some(value => !exactUrl(value))) return null;
    const dated = (caption, published, video, thumbnail) => {
      if (!validCaption(caption) || typeof published !== 'string'
          || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/i.test(published)
          || !Number.isFinite(Date.parse(published))) return null;
      return { caption, createTime: Date.parse(published), mediaUrl: mediaUrl(video), thumbnailUrl: mediaUrl(thumbnail) };
    };
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (!script.textContent || script.textContent.length > 2_500_000) continue;
      let root;
      try { root = JSON.parse(script.textContent); } catch { continue; }
      const entries = (Array.isArray(root) ? root : [root]).flatMap(node =>
        Array.isArray(node?.['@graph']) ? [node, ...node['@graph']] : [node]);
      for (const entry of entries) {
        const types = entry?.['@type'];
        if (types !== 'VideoObject' && !(Array.isArray(types) && types.includes('VideoObject'))) continue;
        const identities = [entry.url, entry['@id'], entry.mainEntityOfPage].filter(Boolean)
          .map(value => typeof value === 'object' ? value['@id'] : value);
        if (!identities.length || !identities.every(exactUrl)) continue;
        if (restricted(entry) || entry.isAccessibleForFree === false || entry.isAccessibleForFree === 'False') return null;
        const found = dated(entry.description, entry.uploadDate || entry.datePublished, entry.contentUrl, entry.thumbnailUrl);
        if (found) return found;
      }
    }
    if (!pageIds.length) return null;
    return dated(meta('meta[property="og:description"]') || meta('meta[name="description"]') || meta('meta[name="twitter:description"]'),
      meta('meta[property="article:published_time"]'),
      meta('meta[property="og:video"]') || meta('meta[property="og:video:url"]'),
      meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]'));
  }, { origin: ORIGIN, path, handle: identity[1], id: identity[2], includeMedia });
  if (!item) return null;
  const raw = String(item.createTime ?? '');
  const milliseconds = /^\d{10}$/.test(raw) ? Number(raw) * 1000 : /^\d{13}$/.test(raw) ? Number(raw) : NaN;
  const createTime = Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
  return { url, caption: item.caption, createTime,
    ...(includeMedia && { mediaUrl: item.mediaUrl, thumbnailUrl: item.thumbnailUrl }) };
}

function boundedCount(value, fallback, cap) {
  return Number.isSafeInteger(value) ? Math.min(cap, Math.max(0, value)) : fallback;
}

function interleaveOriginals(searchResults, limit) {
  const selected = [];
  const seen = new Set();
  const maxRank = Math.max(0, ...searchResults.map(urls => urls.length));
  for (let rank = 0; rank < maxRank; rank++) {
    for (const urls of searchResults) {
      const url = urls[rank];
      if (!url) continue;
      const id = url.split('/').at(-1);
      if (seen.has(id)) continue;
      seen.add(id);
      selected.push(url);
      if (selected.length === limit) return selected;
    }
  }
  return selected;
}

function accessStop(stage, reason, status, rawRetryAfter, now) {
  const retryAfter = retryAfterAt(rawRetryAfter, now);
  return {
    stage, reason, status,
    ...(retryAfter && { retryAfter }),
    nextRetryAt: tikTokRetryAt(rawRetryAfter, now),
  };
}

function watchBrowserRefusals(page, clock) {
  let refusal = null;
  const pending = new Set();
  const observe = response => {
    const url = tiktokUrl(response.url());
    if (!url || !(SEARCH_RESULT_PATH.test(url.pathname) || SEARCH_PATH.test(url.pathname) || VIDEO_SEARCH_PATH.test(url.pathname))) return;
    const status = response.status();
    const noticed = clock();
    const check = Promise.resolve().then(async () => {
      const retryAfter = await response.headerValue('retry-after');
      if (retryAfter === null && status < 400) return;
      const reason = SEARCH_RESULT_PATH.test(url.pathname) ? 'search-response-refused' : 'document-http-error';
      const failure = accessStop('search', reason, status, retryAfter, noticed);
      if (!refusal || failure.nextRetryAt > refusal.nextRetryAt) refusal = failure;
    }).catch(() => {
      if (status >= 400) {
        refusal ||= accessStop('search', 'search-response-refused', status, null, noticed);
      }
    });
    pending.add(check);
    void check.finally(() => pending.delete(check));
  };
  page.on('response', observe);
  return {
    async current() {
      await Promise.all(pending);
      return refusal;
    },
    close() { page.off('response', observe); },
  };
}

export async function collectTikTokBrowserEvidence(page, {
  keywords = [], maxQueries = 1, maxPosts = 3, nextRetryAt = '', timeoutMs = 12000, settleMs = 700,
  now, clock = () => now || new Date(), previewFirst = false, onProgress, skipVideo = () => false, pendingOriginals = [], resumeAfter, priority,
} = {}) {
  const result = { posts: [], queryCount: 0, videoCount: 0, errors: [], stop: null };
  const previews = new Map();
  const previousIds = [];
  if (previewFirst) result.previewCount = 0;
  const stop = failure => {
    result.errors.push(failure);
    result.stop = failure;
    return result;
  };
  if (Date.parse(nextRetryAt) > +clock()) return stop({
    stage: 'before-navigation', reason: 'cooldown', nextRetryAt,
  });
  const selected = [...new Set(keywords.filter(term => typeof term === 'string').map(term => term.trim())
    .filter(term => term && term.length <= 160))].slice(0, boundedCount(maxQueries, 1, previewFirst ? PREVIEW_QUERIES : MAX_QUERIES));
  const limit = boundedCount(maxPosts, 3, previewFirst ? 16 : MAX_POSTS);
  if (!selected.length || !limit) return result;
  const timeout = boundedCount(timeoutMs, 12000, 15000) || 1;
  const pause = boundedCount(settleMs, 700, 2000);
  const searchResults = [];
  const monitor = watchBrowserRefusals(page, clock);
  let stage = 'session';
  let interruptedGrid = null;

  async function controlRefusal(failure) {
    const refusal = await pageRefusal();
    if (refusal) return refusal;
    const previous = previewFirst && result.queryCount > 0;
    if (previous && !hasExactSearch(page.url(), selected[result.queryCount - 1], true))
      return { ...failure, detail: 'previous-search-changed' };
    const dialogs = page.locator('dialog[open], [role="dialog"], [aria-modal="true"], iframe[src*="captcha" i]')
      .filter({ visible: true });
    if (await dialogs.count()) {
      // Only a fixed classification can leave the page. Never close a
      // dialog or submit a search while the overlay is visible.
      const category = await dialogs.evaluateAll(nodes => {
        const text = nodes.map(node => node.innerText || '').join(' ');
        if (nodes.some(node => node.matches('iframe') || node.querySelector('iframe[src*="captcha" i],[id*="captcha" i]'))
          || /captcha|security check|sicherheits(?:über)?prüfung|verify (?:that )?you|bestätige,? dass du|ungewöhnlicher datenverkehr/i.test(text)) return 'verification';
        if (/anmelden|einloggen|log in|sign in|registrieren/i.test(text)) return 'login';
        if (/pause einlegen|bildschirmzeit|screen time|take a break/i.test(text)) return 'usage';
        if (/cookie|datenschutz|privacy|zustimmen|consent/i.test(text)) return 'consent';
        if (/tiktok.app|app herunterladen|download (the )?app/i.test(text)) return 'app';
        if (/benachrichtigung|notification/i.test(text)) return 'notifications';
        if (nodes.some(node => node.querySelector('[role="combobox"],[type="search"]'))) return 'search-panel';
        return 'other';
      });
      onProgress?.({ queryCount:result.queryCount, previewCount:previews.size, dialog:category });
      if (category==='verification') return accessStop(stage,'access-challenge',403,null,clock());
      if (category==='login') return {stage,reason:'login-wall'};
      if (category==='other' && !failure.detail) {
        await dialogs.first().waitFor({ state:'hidden',timeout:Math.min(3000,timeout) }).catch(()=>{});
      }
      const late = await pageRefusal();
      if (late) return late;
      if (category!=='other' || await dialogs.count()) return { ...failure, detail:'visible-dialog' };
      if (previous && !hasExactSearch(page.url(), selected[result.queryCount - 1], true))
        return { ...failure, detail: 'previous-search-changed' };
    }
    if (!await page.evaluate(visibleAccountNavigation)) return { stage, reason: 'session-unverified' };
    return monitor.current();
  }

  async function navigate(url) {
    if (result.queryCount + result.videoCount) await page.waitForTimeout(REQUEST_SPACING_MS);
    const before = interruptedGrid && stage === 'video' && !result.videoCount
      ? await controlRefusal(interruptedGrid) : await monitor.current();
    if (before) return before;
    if (stage === 'video') result.videoCount++;
    const document = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    const retryAfter = document ? await document.headerValue('retry-after') : null;
    if (previewFirst && stage === 'video' && retryAfter === null && [404, 410].includes(document?.status())
        && page.url() === url) {
      return await pageRefusal() || { stage, reason: 'original-removed', status: document.status() };
    }
    if (document && (!document.ok() || retryAfter !== null)) {
      return accessStop(stage, 'document-http-error', document.status(), retryAfter, clock());
    }
    if (pause) await page.waitForTimeout(pause);
    return pageRefusal(document);
  }

  async function pageRefusal(document) {
    const response = await monitor.current();
    if (response) return response;
    if (!tiktokUrl(page.url())) return { stage, reason: 'unexpected-origin' };
    const refusal = await tikTokAccessRefusal(page, document);
    if (!refusal) return null;
    if (refusal.transportReason === 'login-wall') return { stage, reason: 'login-wall', status: refusal.status };
    return accessStop(stage, refusal.transportReason, refusal.status, refusal.retryAfter, clock());
  }

  async function waitForAccount() {
    await page.waitForFunction(visibleAccountNavigation, undefined, { timeout: Math.min(timeout, 5000) }).catch(() => {});
    return await page.evaluate(visibleAccountNavigation);
  }

  async function searchFromPage(keyword) {
    await page.waitForTimeout(REQUEST_SPACING_MS);
    const before = await pageRefusal();
    if (before) return before;
    const ready = await waitForAccount();
    const after = await pageRefusal();
    if (after) return after;
    if (!ready) return { stage, reason: 'session-unverified' };
    const searchbox = page.getByRole('searchbox', { name: /^(?:suchen|search)$/i }).filter({ visible: true });
    const searchInput = page.locator([
      'input[role="combobox"][name="q"]', 'input[role="combobox"][type="search"]',
      'input[role="combobox"][data-e2e="search-user-input"]',
      'form[action="/search"] input[role="combobox"]:not([name])', '[role="search"] input[role="combobox"]',
    ].join(',')).filter({ visible: true });
    const combos = page.getByRole('combobox').filter({ visible: true });
    let control = 'open-search';
    let combobox = searchInput;
    const missing = () => ({ stage, reason: 'normal-search-controls-unavailable', control });
    const searchTarget = () => combobox.evaluate(input => {
      if (!(input instanceof HTMLInputElement) || !['text','search'].includes(input.type)) return false;
      const form = input.form;
      if (form) {
        if (form.method !== 'get') return false;
        if (form.getAttribute('action')) {
          const url = new URL(form.action);
          if (url.origin !== location.origin || !/^\/search(?:\/video)?\/?$/.test(url.pathname)) return false;
        }
      }
      // A newly opened, unnamed search widget can be outside a form.
      return input.name === 'q' || input.type === 'search' || input.dataset.e2e === 'search-user-input'
        || !!input.closest('[role="search"]') || (!input.name && (!form || !!form.getAttribute('action')));
    }, undefined, { timeout });
    const check = () => controlRefusal(missing());
    try {
      // The search panel may still be open. Clicking its toggle again hides
      // the input. Reuse only a unique, editable, search-specific control.
      const blocked = await check();
      if (blocked) return blocked;
      const count = await searchInput.count();
      if (count > 1) return missing();
      if (!count || !await searchInput.isEditable({ timeout })) {
        const alreadyVisible = await combos.count();
        await searchbox.click({ timeout });
        control = 'fill-search';
        const opened = await check();
        if (opened) return opened;
        // A newly revealed single combo is also supported on older layouts.
        if (!alreadyVisible && !await searchInput.count()) combobox = combos;
      }
      control = 'fill-search';
      if (!await searchTarget()) return missing();
      await combobox.fill(keyword, { timeout });
      const beforeSubmit = await check();
      if (beforeSubmit) return beforeSubmit;
      if (!await searchTarget() || await combobox.inputValue({ timeout }) !== keyword) return missing();
    } catch {
      return await pageRefusal() || missing();
    }
    result.queryCount++;
    try {
      await Promise.all([
        page.waitForURL(url => hasExactSearch(url.href, keyword, previewFirst), { waitUntil: 'domcontentloaded', timeout }),
        combobox.press('Enter', { timeout }),
      ]);
      // A stationary pointer over a navigation item can leave its hover
      // panel open after a client-side search. Park it away from the menu.
      if (previewFirst) await page.mouse.move(1,1);
    } catch {
      return await pageRefusal() || { stage, reason: 'search-page-mismatch' };
    }
    return pageRefusal();
  }

  try {
    const initial = await navigate(ORIGIN + '/foryou?lang=de-DE');
    if (initial) return stop(initial);
    for (const keyword of selected) {
      stage = 'search';
      const refused = await searchFromPage(keyword);
      // The next input can disappear before Enter. Only finish the already
      // verified grid, never submit another query or guess a search URL.
      const missingControl = refused?.reason === 'normal-search-controls-unavailable';
      const canFinishGrid = missingControl && previewFirst && previews.size > 0 && result.queryCount > 0;
      if (refused && refused.reason !== 'search-page-mismatch' && !canFinishGrid) return stop(refused);
      if (refused || !hasExactSearch(page.url(), keyword, previewFirst)) {
        const failure = refused || { stage, reason: 'search-page-mismatch' };
        if (!searchResults.length && !previews.size) return stop(failure);
        if (previewFirst) {
          const ready = await waitForAccount();
          const late = await pageRefusal();
          if (late) return stop(late);
          if (!ready) return stop({ stage, reason: 'session-unverified' });
          if (missingControl) {
            const blocked = await controlRefusal(failure);
            if (blocked) return stop(blocked);
            interruptedGrid = failure;
          }
        }
        result.errors.push(failure);
        break;
      }
      if (previewFirst) {
        const guard = async () => {
          const failure = await pageRefusal();
          if (failure) return failure;
          if (!hasExactSearch(page.url(), keyword, true)) return { stage, reason: 'search-page-mismatch' };
          if (!await waitForAccount()) return await pageRefusal() || { stage, reason: 'session-unverified' };
          return monitor.current();
        };
        const failure = await collectPreviewGrid(page, keyword, { previews, previousIds, guard, timeout, spacing: REQUEST_SPACING_MS });
        if (failure) return stop(failure);
        result.previewCount = previews.size;
        onProgress?.({ queryCount: result.queryCount, previewCount: previews.size });
        if (previews.size >= PREVIEW_LIMIT) break;
        continue;
      }
      const urls = await visibleVideoLinks(page, keyword, MAX_POSTS, timeout);
      const ready = await waitForAccount();
      const late = await pageRefusal();
      if (late) return stop(late);
      if (!hasExactSearch(page.url(), keyword)) {
        const failure = { stage, reason: 'search-page-mismatch' };
        if (!searchResults.length) return stop(failure);
        result.errors.push(failure);
        break;
      }
      if (!ready) return stop({ stage, reason: 'session-unverified' });
      if (!urls.length && !await page.getByText(/^(?:keine ergebnisse(?: gefunden)?|no results found)[.!]?$/i)
        .filter({ visible: true }).first().isVisible()) {
        return stop({ stage, reason: 'rendered-results-unverified' });
      }
      searchResults.push(urls);
    }
    let candidates;
    if (previewFirst) {
      result.previouslyChecked = 0;
      const { selected: ranked, ...counts } = rankTikTokPreviews([...previews.values()], {
        now: clock(), maxPosts: limit, priority, skipVideo: url => {
          if (!skipVideo(url)) return false;
          result.previouslyChecked++;
          return true;
        },
      });
      Object.assign(result, counts);
      candidates = ranked.map(card => card.url);
      const queued = pendingTikTokOriginals(pendingOriginals, clock(), resumeAfter)
        .filter(row => !skipVideo(row.url));
      const previous = queued.slice(0, Math.floor(limit / 2));
      if (previous.length) {
        const ids = new Set(previous.map(row => row.url.split('/').at(-1)));
        candidates = [...previous.map(row => row.url), ...candidates.filter(url => !ids.has(url.split('/').at(-1)))].slice(0, limit);
        result.resumedOriginals = previous.length;
        const selectedIds = new Set(candidates.map(url => url.split('/').at(-1)));
        result.remainingOriginals = queued.filter(row => !selectedIds.has(row.url.split('/').at(-1)));
      }
    } else candidates = interleaveOriginals(searchResults, limit);
    stage = 'video';
    for (const candidate of candidates) {
      const blocked = await navigate(candidate);
      if (blocked?.reason === 'original-removed') {
        result.errors.push(blocked);
        continue;
      }
      if (blocked) return stop(blocked);
      const post = await readPublicTikTokOriginal(page, candidate);
      const late = await pageRefusal();
      if (late) return stop(late);
      if (post) result.posts.push(post);
      else result.errors.push({ stage, reason: 'public-original-unverified' });
    }
  } catch {
    return stop(await monitor.current() || { stage, reason: 'browser-read-unavailable' });
  } finally {
    monitor.close();
    if (previewFirst && result.stop?.reason === 'normal-search-controls-unavailable' && previews.size) {
      const at = clock();
      const { selected: ranked, ...counts } = rankTikTokPreviews([...previews.values()], { now: at, maxPosts: limit, priority, skipVideo });
      Object.assign(result, counts);
      result.pendingOriginals = pendingTikTokOriginals(ranked.map(card => ({ url: card.url, at: +at })), at);
    }
  }
  return result;
}

function hasExactSearch(value, keyword, videos = false) {
  const url = tiktokUrl(value);
  return Boolean(url && (SEARCH_PATH.test(url.pathname) || (videos && VIDEO_SEARCH_PATH.test(url.pathname))) && url.searchParams.getAll('q').length === 1
    && url.searchParams.get('q') === keyword);
}
