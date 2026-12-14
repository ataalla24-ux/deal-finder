// Read the rendered video cards only. Preview text is never sent to the
// importer. A card has to bind one visible date and caption to one video.
export const PREVIEW_LIMIT = 1200;
export const PREVIEW_QUERIES = 48;
// Stop scrolling at the original threshold. Keep extra cards already
// rendered by TikTok in the final batch without another page request.
const SCROLL_TARGET = 48;
const PER_QUERY = 72;
const MAX_SCROLLS = 3;

function gridSnapshot({ keyword, minimum, scroll, previousIds, limit }) {
  const page = new URL(location.href);
  if (page.origin !== 'https://www.tiktok.com' || !/^\/search(?:\/video)?\/?$/.test(page.pathname)
    || page.searchParams.getAll('q').length !== 1 || page.searchParams.get('q') !== keyword) return false;
  const visible = node => node?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const clean = node => visible(node) ? node.innerText?.replace(/\s+/g, ' ').trim() || '' : '';
  const found = new Map();
  let end;
  const anchors = document.querySelectorAll('main a[href*="/video/"], [role="main"] a[href*="/video/"]');
  for (const link of anchors) {
    if (!visible(link)) continue;
    let url;
    try { url = new URL(link.href); } catch { continue; }
    if (url.origin !== page.origin || url.username || url.password) continue;
    const match = url.pathname.match(/^\/@([a-z0-9._-]{2,40})\/video\/(\d{16,22})\/?$/i);
    if (!match || found.has(match[2])) continue;
    // The top and video grids use different wrappers around the same metadata.
    let card = link.parentElement;
    for (let depth = 0; depth < 7 && card; depth++, card = card.parentElement) {
      if (card.matches('main,[role="main"]') || card.querySelectorAll('a[href*="/video/"]').length !== 1) break;
      const desc = card.querySelector('[data-e2e="search-card-desc"]');
      if (!desc) continue;
      const text = clean(desc.querySelector('[data-e2e="search-card-video-caption"]'));
      const author = clean(desc.querySelector('[data-e2e="search-card-user-unique-id"],[data-e2e="search-card-user-link"]'));
      const dateLabel = clean(desc.querySelector('time,[data-e2e="search-card-time"],[class*="DivTimeTag"]'));
      if (text && author && dateLabel && dateLabel.length <= 48) {
        found.set(match[2], { url: page.origin + '/@' + match[1] + '/video/' + match[2], text: text.slice(0, 1800), dateLabel });
        end = link;
      }
      break;
    }
    if (found.size >= limit) break;
  }
  if (scroll && end) end.scrollIntoView({ block: 'start', behavior: 'instant' });
  if (minimum) return found.size >= minimum && (!previousIds?.length || [...found.keys()].some(id => !previousIds.includes(id)));
  return Array.from(found.values());
}

export async function collectPreviewGrid(page, keyword, { previews, guard, timeout, spacing, previousIds }) {
  let failure = await guard();
  if (failure) return failure;
  // Keep the search page that TikTok rendered. Switching tabs discards
  // the existing grid and can replace usable results with an empty skeleton.
  const ids = new Set();
  for (let round = 0; round <= MAX_SCROLLS; round++) {
    // A client-side navigation may update q before the previous grid unmounts.
    // Wait for changed IDs, then still accept a truly identical grid as duplicates.
    await page.waitForFunction(gridSnapshot, { keyword, limit: PER_QUERY, minimum: ids.size + 1, previousIds: round ? [] : previousIds },
      { timeout: round ? Math.min(3500, timeout) : timeout, polling: 250 }).catch(() => {});
    failure = await guard();
    if (failure) return failure;
    const cards = await page.evaluate(gridSnapshot, { keyword, limit: PER_QUERY });
    if (!cards) return { stage: 'search', reason: 'search-page-mismatch' };
    const previous = ids.size;
    for (const card of cards) {
      const id = card.url.split('/').at(-1);
      ids.add(id);
      if (!previews.has(id)) previews.set(id, card);
      if (previews.size >= PREVIEW_LIMIT || ids.size >= PER_QUERY) break;
    }
    if (ids.size === previous || previews.size >= PREVIEW_LIMIT || ids.size >= SCROLL_TARGET || round === MAX_SCROLLS) break;
    await page.waitForTimeout(spacing);
    failure = await guard();
    if (failure) return failure;
    await page.evaluate(gridSnapshot, { keyword, limit: PER_QUERY, scroll: true });
  }
  if (!ids.size && !await page.getByText(/^(?:keine ergebnisse(?: gefunden)?|no results found)[.!]?$/i)
    .filter({ visible: true }).first().isVisible()) return { stage: 'search', reason: 'rendered-results-unverified' };
  previousIds.splice(0, previousIds.length, ...ids);
  return guard();
}
