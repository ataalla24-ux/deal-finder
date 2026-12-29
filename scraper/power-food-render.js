import { accessSync, constants, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readPowerBrowserPage } from './power-browser-page.js';
import { isAllowedFoodUrl } from './power-food-sources.js';

const pageUrl = 'https://www.burgerking.at/de/king-deal-king-des-monats';
const cms = 'https://czqk28jt.apicdn.sanity.io/v2023-08-01/graphql/prod_bk_at/gen3';
const selector = 'main [data-testid="static-page"]';
export function renderedPowerTarget(url, source) {
  return source?.render === true && source.name === 'Burger King' && url === pageUrl && isAllowedFoodUrl(url, source);
}

// Only the Austrian public page, its own static assets and the read-only CMS
// requests used by this page. No login, analytics, order or consent requests.
export function permittedPowerResource(request) {
  const url = new URL(request.url());
  if (url.username || url.password || url.hash) return false;
  const path = url.origin + url.pathname;
  if (request.method() === 'GET') {
    if (path === cms) {
      const queries=url.searchParams.getAll('query');
      return request.resourceType()==='fetch' && queries.length===1
        && /^query\s+[A-Za-z]+\b/.test(queries[0]) && !/\b(?:mutation|subscription)\b/i.test(queries[0])
        && queries[0].match(/^query\s+([A-Za-z]+)/)[1]===url.searchParams.get('operationName');
    }
    if (url.search) return false;
    if (url.origin === 'https://www.burgerking.at') {
      return /^\/static\/js\/[a-zA-Z0-9._-]+\.js$/.test(url.pathname)
        || url.pathname === '/assets/bk/fonts-bk.css' || url.pathname === '/robots.txt';
    }
    return url.origin === 'https://intl-prod-bk-cdn.rbictg.com' && /^\/locales\/(de-AT|en)\.[a-f0-9]+\.json$/.test(url.pathname);
  }
  // The site's own public GetStaticPage query is sent as a POST. Pin both
  // the exact read operation and its sole variable, the public page ID.
  if (request.method() !== 'POST' || request.resourceType() !== 'fetch' || path !== cms
    || url.searchParams.get('operationName') !== 'GetStaticPage'
    || [...url.searchParams.keys()].some(key=>!['operationName','tag'].includes(key))) return false;
  const body = request.postDataJSON();
  return body?.operationName === 'GetStaticPage' && Object.keys(body).length === 3
    && body.variables === '{"id":"b2955812-bb90-4567-9fb1-013490f7ac43"}'
    && createHash('sha256').update(body.query).digest('hex') === '23a6bf3dc731d11f47eb4babd2c6e66e24ae7ba1e6be01a8bca2f901f885a3bb';
}

export async function fetchRenderedPowerPage(url, source) {
  if (!renderedPowerTarget(url, source) || process.env.POWER_BROWSER_VERIFY !== '1') throw Error('Unapproved render');
  const { chromium } = await import('playwright');
  const home = mkdtempSync(join(tmpdir(),'power-check-'));
  let browser, timer;
  try {
    let executablePath;
    if (process.platform === 'linux') {
      try { accessSync('/usr/bin/google-chrome', constants.X_OK); executablePath='/usr/bin/google-chrome'; }
      catch { /* Use the installed Playwright browser. */ }
    }
    browser = await chromium.launch({ headless:true, executablePath, timeout:5000,
      env:{ HOME:home, PATH:'/usr/bin:/bin', LANG:'C.UTF-8' } });
    const deadline = Date.now()+12000;
    timer = setTimeout(()=>browser.close().catch(()=>{}),12000);
    const context = await browser.newContext({ locale:'de-AT', acceptDownloads:false, serviceWorkers:'block' });
    const page = await context.newPage();
    await context.routeWebSocket('**/*', socket=>socket.close());
    let navigated=false, requests=0, requestedContent=false, readContent=false;
    await context.route('**/*', async route=>{
      try {
        const request=route.request(), remaining=deadline-Date.now();
        if (remaining <= 0 || request.frame() !== page.mainFrame() || requests>=48) return await route.abort();
        if (request.isNavigationRequest()) {
          if (navigated || request.method()!=='GET' || request.url()!==pageUrl) return await route.abort();
          navigated=true;
        } else if (!permittedPowerResource(request)) return await route.abort();
        if (request.method()==='POST') {
          if (requestedContent) return await route.abort();
          requestedContent=true;
        }
        requests++;
        const response=await route.fetch({maxRedirects:0, maxRetries:0, timeout:remaining});
        if (response.status()!==200 || response.headers()['retry-after'] || response.headers()['content-disposition']
            || (request.isNavigationRequest() && !/^text\/html\b/i.test(response.headers()['content-type']||''))) {
          return await route.abort();
        }
        if (request.method()==='POST') readContent=true;
        await route.fulfill({response});
      } catch { await route.abort().catch(()=>{}); }
    });
    const result=await readPowerBrowserPage(page,url,{timeoutMs:Math.max(1,deadline-Date.now()),
      renderReadySelector:selector,renderReadyHeading:'King des Monats',renderReadySection:'King Deal'});
    const visibleText=await page.locator(selector).innerText({timeout:Math.max(1,deadline-Date.now())});
    if (!navigated || !readContent || page.url()!==pageUrl || Date.now()>deadline) throw Error('Incomplete render');
    return {...result,visibleText};
  } finally {
    clearTimeout(timer);
    await browser?.close();
    rmSync(home,{recursive:true,force:true});
  }
}
