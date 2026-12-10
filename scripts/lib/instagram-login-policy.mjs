export function instagramLoginCredentials(env) {
  const username = String(env.INSTAGRAM_USERNAME || env.IG_USERNAME || '').trim();
  // Password whitespace is significant; never apply display-text normalization.
  const password = String(env.INSTAGRAM_PASSWORD || env.IG_PASSWORD || '');
  if (!username) throw new Error('INSTAGRAM_USERNAME/IG_USERNAME fehlt');
  if (!password) throw new Error('INSTAGRAM_PASSWORD/IG_PASSWORD fehlt');
  return { username, password };
}

export function loginConfigurationAudit(env) {
  const password = String(env.INSTAGRAM_PASSWORD || env.IG_PASSWORD || '');
  const username = String(env.INSTAGRAM_USERNAME || env.IG_USERNAME || '');
  return {
    passwordConfigured: Boolean(password),
    legacyPasswordNormalizationWouldChange: password ? password.replace(/\s+/g, ' ').trim() !== password : null,
    usernameRequiresTrimming: username ? username.trim() !== username : null,
    credentialValuesDisclosed: false,
  };
}

export function workflowMaskValue(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function instagramSessionRoute(value, username) {
  try {
    const url = new URL(value), route = url.pathname.toLowerCase().replace(/\/$/, '') || '/';
    if (!/^(?:www\.|m\.)?instagram\.com$/.test(url.hostname) || url.protocol !== 'https:') return 'foreign-origin';
    if (route === '/') return 'home';
    if (username && route === `/${String(username).toLowerCase()}`) return 'own-profile';
    if (/^\/accounts\/onetap(?:\/|$)/.test(route)) return 'save-login';
    if (/^\/(?:challenge|checkpoint)(?:\/|$)|^\/auth_platform\/|^\/accounts\/login\/two_factor/.test(route)) return 'challenge';
    if (/^\/accounts\/login(?:\/|$)/.test(route)) return 'login';
    if (/^\/(?:consent|privacy\/consent|accounts\/consent)(?:\/|$)/.test(route)) return 'consent';
    if (/^\/(?:accounts\/password|suspended|disabled)(?:\/|$)/.test(route)) return 'account-restricted';
    if (/^\/accounts\/edit(?:\/|$)/.test(route)) return 'edit-profile';
    if (/^\/(?:explore|direct|reels)(?:\/|$)/.test(route)) return 'normal-section';
    if (/^\/[a-z0-9._]{1,30}$/.test(route)) return 'other-profile';
  } catch {}
  return 'other';
}

const loginRejection = /(?:die eingegebenen )?login-informationen sind nicht korrekt|anmeldeinformationen sind (?:nicht korrekt|falsch)|(?:your |the )?password (?:you entered )?(?:was|is) (?:incorrect|not correct)|wrong password|invalid password|incorrect (?:username or password|login (?:details|information))|(?:das )?passwort (?:ist falsch|ist nicht korrekt)|(?:your )?login info(?:rmation)? (?:is )?(?:incorrect|not correct)/i;

export function instagramLoginPageState(url, text, { loginFeedback = text } = {}) {
  const signal = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const route = instagramSessionRoute(url, '');
  if (route === 'foreign-origin') return 'unknown';
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch { return 'unknown'; }
  if (/please wait a few minutes|try again later|too many requests|versuche es später|versuch es später|zu viele anfragen/.test(signal)) return 'rate-limited';
  if (/sieh in deinen e-mails nach|check your (?:e-?mail|inbox)|(?:e-?mail|email).{0,80}(?:code|bestätigung)|code.{0,80}(?:e-?mail|email)/.test(signal)) return 'email-code';
  if (/authenticator|authentifizierungs.?app|authentication app|two-factor|zweistufige|zwei-faktor/.test(signal) || /two_factor/.test(pathname)) return 'two-factor';
  if (route === 'account-restricted' || /\/challenge\/|\/checkpoint\/|\/auth_platform\/codeentry/i.test(pathname)
    || /confirm (?:it'?s|it is) you|suspicious|help us confirm|verify your account|verdächtig|security code|sicherheitscode|verification code/.test(signal)) return 'challenge';
  if (['home', 'login'].includes(route) && loginRejection.test(String(loginFeedback || '').replace(/\s+/g, ' '))) return 'login-rejected';
  return 'unknown';
}

export function instagramLoginRequestEndpoint(value, method) {
  if (method !== 'POST') return '';
  try {
    const url = new URL(value);
    if (!['https://www.instagram.com', 'https://instagram.com'].includes(url.origin) || url.username || url.password) return '';
    const route = url.pathname.replace(/\/$/, '');
    if (route === '/api/v1/web/accounts/login/ajax') return 'web-login';
    if (route === '/accounts/login/ajax') return 'legacy-web-login';
    if (route === '/api/v1/bloks/apps/com.bloks.www.bloks.caa.login.async.send_login_request') return 'bloks-login';
  } catch {}
  return '';
}

export function instagramSameOriginPostFamily(value, method) {
  if (method !== 'POST') return '';
  try {
    const url = new URL(value);
    if (url.origin !== 'https://www.instagram.com' || url.username || url.password) return '';
    const known = instagramLoginRequestEndpoint(value, method);
    if (known) return known;
    if (/^\/accounts\/login\/?$/.test(url.pathname)) return 'login-form-post';
    if (/^\/(?:api\/v1\/)?bloks(?:\/|$)/.test(url.pathname)) return 'other-bloks';
    if (/^\/(?:api\/graphql|graphql)(?:\/|$)/.test(url.pathname)) return 'graphql';
    return 'other';
  } catch { return ''; }
}

export function instagramLoginResponseResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'unknown';
  const code = String(value.error_type || value.errorType || value.message || '').toLowerCase();
  if (['rate_limited', 'rate_limit_error', 'throttled'].includes(code)) return 'rate-limited';
  if (code === 'challenge_required' || code === 'checkpoint_required' || value.checkpoint_required === true) return 'challenge';
  if (value.two_factor_required === true || code === 'two_factor_required') return 'two-factor';
  if (['bad_password', 'invalid_password', 'invalid_user', 'invalid_credentials'].includes(code)) return 'credentials-rejected';
  if (value.authenticated === true) return 'authenticated';
  if (value.authenticated === false) return value.user === false ? 'user-not-found' : 'not-authenticated';
  return 'unknown';
}

export function instagramLoginRetryAt(value, now = Date.now()) {
  const header = typeof value === 'string' ? value.trim() : '';
  if (!header) return '';
  const retryMs = /^\d+$/.test(header) ? now + Number(header) * 1000
    : /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header) ? Date.parse(header) : NaN;
  return Number.isFinite(retryMs) && retryMs >= now && retryMs <= 8.64e15 ? new Date(retryMs).toISOString() : '';
}
