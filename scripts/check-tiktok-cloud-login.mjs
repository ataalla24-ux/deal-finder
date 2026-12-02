import fs from 'node:fs';
import { chromium } from 'playwright';

const mode = process.env.TIKTOK_LOGIN_TEST_MODE || 'inspect';
if (!['inspect', 'inspect-password'].includes(mode)) throw new Error('Unsupported login inspection mode');
const report = {
  checkedAt: new Date().toISOString(), mode,
  runId: process.env.GITHUB_RUN_ID || null,
  checkout: process.env.GITHUB_SHA || null,
  credentialsUsed: false, loginSubmitted: false,
};
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Europe/Vienna', viewport: { width: 1366, height: 900 } });
  const postOrigins = new Map();
  const postPaths = new Map();
  context.on('request', request => {
    if (request.method() !== 'POST') return;
    try { const u = new URL(request.url()); postOrigins.set(u.origin, (postOrigins.get(u.origin) || 0) + 1);
      if (['www.tiktok.com','web-sg.tiktok.com','login-us.www.tiktok.com','login-eu.www.tiktok.com','verification.tiktokw.us','mssdk.tiktokw.us'].includes(u.hostname)) {
        const path = u.pathname.split('/').map(part => !part || /^[a-z][a-z0-9_-]{0,40}$/i.test(part) ? part : '[redacted]').join('/');
        const key = u.origin + path; postPaths.set(key, (postPaths.get(key) || 0) + 1);
      }
    } catch {}
  });
  const page = await context.newPage();
  const response = await page.goto('https://www.tiktok.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
  report.httpStatus = response?.status() ?? null;
  await page.waitForTimeout(2500);
  if (mode === 'inspect-password' && new URL(page.url()).origin === 'https://www.tiktok.com' && response?.status() === 200) {
    await page.getByRole('link', { name: 'Use phone / email / username', exact: true }).click({ timeout: 5000 });
    await page.waitForTimeout(1500);
    await page.getByRole('link', { name: 'Log in with email or username', exact: true }).click({ timeout: 5000 });
    await page.waitForTimeout(1500);
  }
  report.origin = new URL(page.url()).origin;
  report.pathname = new URL(page.url()).pathname;
  if (report.origin === 'https://www.tiktok.com') {
    report.visibleControls = await page.evaluate(() => [...document.querySelectorAll('button,a,input,[role="button"],[role="link"]')]
      .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      .slice(0, 60).map(el => ({ tag: el.tagName, role: el.getAttribute('role'), type: el.getAttribute('type'),
        text: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 160),
        placeholder: el.getAttribute('placeholder'), name: el.getAttribute('name') })));
    report.framePaths = page.frames().map(frame => { try { const u = new URL(frame.url()); return { origin: u.origin, pathname: u.pathname }; } catch { return {}; } });
    report.forms = await page.evaluate(() => [...document.querySelectorAll('form')].map(form => ({ method: form.method, targetOrigin: new URL(form.action || location.href).origin, targetPath: new URL(form.action || location.href).pathname })));
    report.publicConfigOrigins = await page.evaluate(() => {
      const found = [];
      const visit = (value, key = '', depth = 0, parent = '') => {
        if (depth > 12 || found.length >= 40) return;
        if (typeof value === 'string' && /domain|origin|host|passport/i.test(key)) {
          try { const u = new URL(value.startsWith('http') ? value : 'https://' + value);
            if (/(?:^|\.)tiktok(?:v)?\.(?:com|us)$/.test(u.hostname)) found.push({ key, parent, origin: u.origin });
          } catch {}
        } else if (value && typeof value === 'object') {
          for (const [childKey, child] of Object.entries(value)) visit(child, childKey, depth + 1, key);
        }
      };
      for (const id of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE']) {
        try { visit(JSON.parse(document.getElementById(id)?.textContent || '{}')); } catch {}
      }
      return found;
    });
    report.publicPostOrigins = [...postOrigins].map(([origin, count]) => ({ origin, count }));
    report.publicPostPaths = [...postPaths].map(([path, count]) => ({ path, count }));
  }
  report.outcome = 'login-page-inspected';
} catch {
  report.outcome = 'login-page-unavailable';
} finally {
  await browser.close();
  fs.mkdirSync('output/playwright/tiktok-cloud-login', { recursive: true });
  fs.writeFileSync('output/playwright/tiktok-cloud-login/report.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
