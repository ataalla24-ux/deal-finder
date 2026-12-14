const ORIGIN = 'https://www.tiktok.com';
const FLAGS = ['trustedOrigin', 'safeForm', 'challenge', 'otp', 'rateLimited', 'authenticated'];
const stoppedState = () => ({ trustedOrigin: false, safeForm: false, challenge: false, otp: false, rateLimited: false, authenticated: false });

// Executed in the page; return only flags, never inputs, page copy or account data.
export function inspectTikTokLoginDocument() {
  const origin = 'https://www.tiktok.com';
  const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const allVisible = selector => [...document.querySelectorAll(selector)].filter(visible);
  const label = el => (el.getAttribute('aria-label') || el.innerText || '').trim();
  const trustedOrigin = location.origin === origin && location.protocol === 'https:' && window === window.top;
  const empty = { trustedOrigin, safeForm: false, challenge: false, otp: false, rateLimited: false, authenticated: false };
  if (!trustedOrigin) return empty;

  const visibleText = (document.body?.innerText || '').slice(0, 100000);
  const challenge = allVisible('iframe[src*="captcha" i], [id*="captcha" i], [class*="captcha" i], [data-e2e="verify-page"]').length > 0
    || /security check|verify (?:you are human|to continue)|complete (?:the )?(?:puzzle|captcha)|sicherheitsüberprüfung/i.test(visibleText);
  const otp = allVisible('input[autocomplete="one-time-code"], input[name="code"], input[name="otp"], input[name="verifyCode"], input[name="verification_code"], input[placeholder*="verification code" i]').length > 0
    || /enter (?:the |your )?(?:\d[- ]digit )?(?:verification |security )?code|two[- ]step verification|two[- ]factor authentication|bestätigungscode eingeben|verifizierungscode eingeben/i.test(visibleText);
  const rateLimited = /too many (?:attempts|requests)|maximum number of attempts|attempt limit reached|too frequently|zu viele (?:versuche|anfragen)/i.test(visibleText);

  const usernames = allVisible('input[name="username"][placeholder="Email or username"][type="text"]');
  const passwords = allVisible('input[type="password"][placeholder="Password"]');
  const buttons = allVisible('button[type="submit"]').filter(el => label(el) === 'Log in');
  let safeForm = false;
  if (location.pathname.replace(/\/$/, '') === '/login/phone-or-email/email'
      && usernames.length === 1 && passwords.length === 1 && buttons.length === 1) {
    const form = usernames[0].form;
    try {
      const target = new URL(form?.action || '', location.href);
      const formTarget = (form?.getAttribute('target') || '').toLowerCase();
      const submitTarget = (buttons[0].getAttribute('formtarget') || '').toLowerCase();
      const actionOverride = buttons[0].getAttribute('formaction');
      const override = actionOverride ? new URL(actionOverride, location.href) : target;
      safeForm = Boolean(form && passwords[0].form === form && buttons[0].form === form
        && target.origin === origin && override.origin === origin
        && !target.username && !target.password && !override.username && !override.password
        && ['', '_self'].includes(formTarget) && ['', '_self'].includes(submitTarget)
        && !usernames[0].disabled && !usernames[0].readOnly && !passwords[0].disabled && !passwords[0].readOnly);
    } catch { /* An unresolved form is unsafe. */ }
  }

  const loginControls = allVisible('a,button,[role="button"],[role="link"],[role="heading"],h1,h2')
    .some(el => /^(?:log in|log in to tiktok|anmelden|bei tiktok anmelden)$/i.test(label(el)));
  const loginForm = allVisible('input[type="password"],input[name="username"][placeholder="Email or username"]').length > 0;
  const ownProfile = allVisible('nav a[href], aside a[href], header a[href], [role="navigation"] a[href], [role="banner"] a[href], a[data-e2e="nav-profile"][href]')
    .some(el => {
      if (el.getAttribute('data-e2e') !== 'nav-profile'
          && !/^(?:profile|my profile|your profile|profil|mein profil)$/i.test(label(el))) return false;
      try {
        const href = new URL(el.getAttribute('href'), location.href);
        return href.origin === origin && !href.username && !href.password && /^\/@[a-z0-9._-]{2,40}\/?$/i.test(href.pathname);
      } catch { return false; }
    });
  const authenticated = ownProfile && !loginControls && !loginForm && !challenge && !otp && !rateLimited
    && !/^\/(?:login|signup|challenge|checkpoint)(?:\/|$)/i.test(location.pathname);
  return { trustedOrigin, safeForm, challenge, otp, rateLimited, authenticated };
}

async function boundedRead(action, timeoutMs = 3000) {
  let timer;
  try {
    return await Promise.race([action(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('login-inspection-timeout')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export function createTikTokLoginAdapter(page, { beforeFill, beforeClick } = {}) {
  let submitted = false;
  async function inspect(timeoutMs = 3000) {
    try {
      const url = new URL(page.url());
      if (url.origin !== ORIGIN || url.username || url.password) return stoppedState();
      const observed = await boundedRead(() => page.evaluate(inspectTikTokLoginDocument), timeoutMs);
      if (!observed || !FLAGS.every(flag => typeof observed[flag] === 'boolean')) throw new Error('login-inspection-invalid');
      // Copy only the allowlisted booleans, even if an adapter/page returns extras.
      return Object.fromEntries(FLAGS.map(flag => [flag, observed[flag]]));
    } catch { throw new Error('login-inspection-failed'); }
  }
  async function requireSafeForm() {
    const current = await inspect();
    if (!current.trustedOrigin || !current.safeForm || current.challenge || current.otp || current.rateLimited || current.authenticated) {
      throw new Error('login-form-unavailable');
    }
  }
  const usernameInput = () => page.getByPlaceholder('Email or username', { exact: true }).filter({ visible: true });
  const passwordInput = () => page.getByPlaceholder('Password', { exact: true }).filter({ visible: true });
  const submitButton = () => page.getByRole('button', { name: 'Log in', exact: true }).filter({ visible: true });
  async function unique(locator) {
    if (await locator.count() !== 1) throw new Error('login-controls-ambiguous');
    return locator;
  }
  return {
    inspect,
    async fillCredentials(username, password) {
      await requireSafeForm();
      const user = await unique(usernameInput());
      beforeFill?.();
      await user.fill(username, { timeout: 3000 });
      await requireSafeForm();
      const pass = await unique(passwordInput());
      beforeFill?.();
      await pass.fill(password, { timeout: 3000 });
    },
    async submitOnce() {
      if (submitted) throw new Error('login-already-submitted');
      await requireSafeForm();
      const button = await unique(submitButton());
      submitted = true;
      beforeClick?.();
      await button.click({ timeout: 4000, noWaitAfter: true });
    },
    async waitForResult() {
      const deadline = Date.now() + 20000;
      let current;
      do {
        current = await inspect(Math.max(1, Math.min(3000, deadline - Date.now())));
        if (!current.trustedOrigin || current.authenticated || current.challenge || current.otp || current.rateLimited) return current;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await page.waitForTimeout(Math.min(250, remaining));
      } while (Date.now() < deadline);
      return current;
    },
  };
}
