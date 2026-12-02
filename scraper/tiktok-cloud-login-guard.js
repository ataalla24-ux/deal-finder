const STATE_FLAGS = ['trustedOrigin', 'safeForm', 'challenge', 'otp', 'rateLimited', 'authenticated'];

function inspectionOutcome(state, { requireForm = false } = {}) {
  if (!state || typeof state !== 'object'
      || !STATE_FLAGS.every(flag => typeof state[flag] === 'boolean')) return 'inspection-unavailable';
  if (!state.trustedOrigin) return 'untrusted-origin';
  if (state.rateLimited) return 'rate-limited';
  if (state.challenge) return 'challenge-required';
  if (state.otp) return 'otp-required';
  if (requireForm && !state.safeForm) return 'unsafe-form';
  return null;
}

// The adapter owns browser timeouts and must inspect the current main-frame form.
// This guard performs no I/O, stores no credentials and never retries a submission.
export async function runBoundedTikTokLogin(adapter, { username, password } = {}) {
  let credentialsUsed = false;
  let loginSubmitted = false;
  const result = (outcome, authenticated = false) => ({
    outcome, credentialsUsed, loginSubmitted, authenticated,
  });
  if (typeof username !== 'string' || !username.trim()
      || typeof password !== 'string' || !password.trim()) return result('missing-credentials');

  try {
    const initial = await adapter.inspect();
    const initialStop = inspectionOutcome(initial);
    if (initialStop) return result(initialStop);
    if (initial.authenticated) return result('authenticated', true);
    if (!initial.safeForm) return result('unsafe-form');

    // Mark attempts before awaiting: an adapter can fail after partially filling
    // or submitting, and an ambiguous result must never authorize a retry.
    credentialsUsed = true;
    await adapter.fillCredentials(username, password);
    const beforeSubmit = await adapter.inspect();
    const submitStop = inspectionOutcome(beforeSubmit, { requireForm: true });
    if (submitStop) return result(submitStop);
    if (beforeSubmit.authenticated) return result('authenticated', true);

    loginSubmitted = true;
    await adapter.submitOnce();
    const after = await adapter.waitForResult();
    const finalStop = inspectionOutcome(after);
    if (finalStop) return result(finalStop);
    return after.authenticated ? result('authenticated', true) : result('not-authenticated');
  } catch {
    // Playwright and site errors can embed passwords, URLs or response bodies.
    return result('login-error');
  }
}
