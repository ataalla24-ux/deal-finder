import { SILVESTER_DAY, SILVESTER_DEAL, silvesterChoices } from './silvester-2026.js';
import { timedWindow, timedChoices, personalChoices, tipDue, suitableForRecap, PRO_MORNING, RECAP } from './deal-tip-time.js';
import { alertChoices, chooseAlert } from './alert-selection.js';
import { acceptsPersonal } from './alert-preferences.js';
import { campaignMessage, dailyMessage, dailyPushDecision, digestTypes, eligiblePushDeals, normalizePushRegistration, pickDailyPush, pickDigestDeals, pushAudience, pushSlot, viennaClock } from './daily-push-policy.js';
import { editorialAudience, editorialSource, selectEditorial, refreshEditorial } from './editorial-push.js';
import { sendFcmPush } from './fcm-push.js';

const DAY = 86400000;
// A saved 'no send' outcome is safe to replace if someone enables a profile
// later that same day. Never reopen an attempted or uncertain delivery.
const skipped = "('not_scheduled','test_environment','transport_not_ready','no_current_deal','stale_selection','repeat_suppressed','missing_current_selection')";
const json = value => Response.json(value, { headers: { 'cache-control': 'no-store' } });
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');

export class DailyPushService {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, provider TEXT, tokenHash TEXT, enabled INTEGER, revision REAL, updated REAL, record TEXT)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS device_token ON devices(tokenHash)');
    this.sql.exec("CREATE INDEX IF NOT EXISTS alert_devices ON devices(id) WHERE enabled=1 AND json_extract(record, '$.personalAlerts') IS NOT NULL");
    this.sql.exec("CREATE INDEX IF NOT EXISTS timed_devices ON devices(id) WHERE enabled=1 AND json_extract(record, '$.adaptiveTiming')=1 AND json_extract(record, '$.personalAlerts') IS NULL");
    this.sql.exec('CREATE TABLE IF NOT EXISTS alert_history (device TEXT, slot TEXT, deal TEXT, attempted REAL, PRIMARY KEY(device, slot, deal))');
    // Keep the offer as it appeared at dispatch, even if its feed ID disappears.
    // Separate from the existing receipt format so old receipts remain usable.
    this.sql.exec('CREATE TABLE IF NOT EXISTS alert_offers (deal TEXT, attempted REAL, offer TEXT, PRIMARY KEY(deal, attempted))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS alert_page (singleton INTEGER PRIMARY KEY, slot INTEGER, lastID TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS campaigns (day TEXT PRIMARY KEY, created REAL, record TEXT)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS deliveries (day TEXT, device TEXT, state TEXT, status INTEGER, PRIMARY KEY(day, device))');
  }
  now() { return Date.now(); }
  rows(query, ...params) { return this.sql.exec(query, ...params).toArray(); }
  ready(provider) {
    return provider === 'apns' ? Boolean(this.env.APNS_TEAM_ID && this.env.APNS_KEY_ID && this.env.APNS_PRIVATE_KEY && this.env.APNS_BUNDLE_ID)
      : Boolean(this.env.FCM_SERVICE_ACCOUNT_JSON);
  }
  async loadSource(includeLocations = false, includeWeekly = true) {
    const get = async url => {
      const response = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'cache-control': 'no-cache' } });
      if (!response.ok) throw new Error('Daily push source unavailable');
      return response.json();
    };
    const snapshot = Math.floor(this.now() / 60000);
    const [feed, state, featured, weekly, locations] = await Promise.all([
      get(`https://freefinder.at/deals.json?push=${snapshot}`),
      get('https://freefinder-referrals.freefinder-stefan.workers.dev/api/deals/state'),
      get(`https://freefinder.at/deal-of-the-day.json?push=${snapshot}`),
      includeWeekly ? get(`https://freefinder.at/deal-of-the-week.json?push=${snapshot}`).catch(() => null) : null,
      includeLocations ? get(`https://freefinder.at/deal-map-locations.json?push=${snapshot}`).catch(() => null) : null,
    ]);
    return { feed, state, featured, weekly, locations };
  }
  async send(device, campaign) {
    const message = campaignMessage(campaign, device.language);
    if (device.provider === 'fcm') return sendFcmPush(this.env, device, campaign, message);
    return this.sendApple(device, campaign, message);
  }
  async fetch(request) {
    const path = new URL(request.url).pathname;
    // Private DO binding only. No public registration or push route forwards to this action.
    if (path === '/invitation' || path === '/invitation-owner-test') {
      const { device, eventId, accountId, expires } = await request.json();
      const qa = path === '/invitation-owner-test';
      if (qa && (this.env.INVITATION_PUSH_QA_ENABLED !== '1' || this.now() >= Date.parse('2026-10-21T20:00:00Z') ||
          accountId !== this.env.INVITATION_PUSH_QA_ACCOUNT || eventId !== await hash('invitation-owner-test:2026-10-20'))) {
        return Response.json({ ok: false, status: 403 }, { status: 403 });
      }
      if (!/^[a-f0-9]{64}$/.test(eventId || '') || !/^[a-f0-9-]{36}$/.test(accountId || '') ||
          !Number.isFinite(expires) || expires <= this.now() || expires > this.now() + DAY ||
          !['apns', 'fcm'].includes(device?.provider) ||
          (qa ? device.provider !== 'apns' || !['sandbox', 'production'].includes(device.environment) : device.environment !== 'production')) {
        return Response.json({ ok: false, status: 400 }, { status: 400 });
      }
      if (!this.ready(device.provider)) return Response.json({ ok: false, status: 503 }, { status: 503 });
      const message = qa ? {
        title: 'TEST: FreeFinder Einladungs-Mitteilung',
        body: 'Dein Push-Test ist angekommen. Dies ist nur ein Test, keine echte Einladung oder Belohnung.',
      } : device.language === 'en' ? {
        title: 'Your invitation was accepted',
        body: 'Someone joined FreeFinder with your invitation. See the status under Invite friends.',
      } : {
        title: 'Deine Einladung wurde angenommen',
        body: 'Jemand ist deiner Einladung zu FreeFinder gefolgt. Den Status findest du unter Freunde einladen.',
      };
      const campaign = { type: 'invitation_accepted', eventId, accountId, day: eventId, expires };
      if (qa) {
        return this.ctx.blockConcurrencyWhile(async () => {
          const key = 'owner-push-test-2026-10-20';
          const prior = await this.ctx.storage.get(key);
          if (prior) return json(prior);
          await this.ctx.storage.put(key, { ok: false, status: 0, claimed: true });
          let result;
          try { result = await this.sendApple(device, campaign, message); }
          catch { result = { ok: false, status: 0 }; }
          await this.ctx.storage.put(key, result);
          return json(result);
        });
      }
      return json(device.provider === 'fcm' ? await sendFcmPush(this.env, device, campaign, message)
        : await this.sendApple(device, campaign, message));
    }
    if (path === '/revoke-token') {
      const { provider, token } = await request.json();
      const tokenHash = await hash(`${provider}:${token}`);
      this.sql.exec("UPDATE devices SET enabled=0, revision=MAX(revision,?), record=json_remove(record, '$.personalAlerts', '$.highlightDistrict', '$.trialUntil') WHERE tokenHash=?", this.now(), tokenHash);
      return json({ ok: true });
    }
    if (path === '/register' || path === '/unregister') {
      const { body, provider } = await request.json();
      let device;
      try { device = normalizePushRegistration(body, provider, this.now()); }
      catch { return Response.json({ ok: false, error: 'Invalid device registration' }, { status: 400 }); }
      const id = await hash(`${provider}:${device.installation}`);
      const tokenHash = await hash(`${provider}:${device.token}`);
      device.enabled = path === '/register' && device.enabled;
      // Do not acknowledge an ignored opt-out as synced after a clock change.
      // Compare both identities so an older installation cannot reclaim a
      // rotated token. Revocation wins ties, including delayed replays.
      const prior = this.rows('SELECT id,tokenHash,revision,enabled FROM devices WHERE id=? OR tokenHash=?', id, tokenHash);
      if (prior.some(old => old.revision > device.revision ||
          (old.revision === device.revision && device.enabled && (!old.enabled || old.id !== id || old.tokenHash !== tokenHash)))) {
        return Response.json({ ok: false, error: 'Registration out of date' }, { status: 409 });
      }
      // A token may move to a new installation ID on re-registration. Carry
      // over only suppression history, never consent, profile or entitlement.
      if (device.enabled && prior.some(old => old.id !== id && old.tokenHash === tokenHash)) {
        this.sql.exec(`INSERT OR IGNORE INTO alert_history (device,slot,deal,attempted)
          SELECT ?, h.slot, h.deal, h.attempted FROM devices d JOIN alert_history h ON h.device=d.id
          WHERE d.tokenHash=? AND d.id<>? AND h.attempted>?`, id, tokenHash, id, this.now() - 7 * DAY);
      }
      if (!device.enabled) {
        delete device.personalAlerts;
        delete device.highlightDistrict;
        delete device.trialUntil;
        delete device.adaptiveTiming;
      } else if (device.trialUntil) {
        const attempted = this.rows('SELECT 1 FROM alert_history WHERE device=? AND attempted>=? LIMIT 1',
          id, device.trialUntil - DAY).length;
        if (attempted) delete device.trialUntil;
        else if (!device.personalAlerts && pushSlot(this.now()) === 'daily') {
          // A first opt-in during the morning window can replace an earlier
          // no-send decision, never an actual provider attempt.
          this.sql.exec(`DELETE FROM deliveries WHERE day=? AND device=? AND state IN ${skipped}`,
            viennaClock(this.now()).day, id);
        }
      }
      this.sql.exec("UPDATE devices SET enabled=0, record=json_remove(record, '$.personalAlerts', '$.highlightDistrict', '$.trialUntil') WHERE tokenHash=? AND id!=?", tokenHash, id);
      this.sql.exec('INSERT OR REPLACE INTO devices VALUES (?, ?, ?, ?, ?, ?, ?)', id, provider, tokenHash,
        device.enabled ? 1 : 0, device.revision, this.now(), JSON.stringify(device));
      return json({ ok: true, registered: path === '/register', transportReady: this.ready(provider) });
    }
    if (path === '/status') {
      return json({ ok: true, enabled: this.env.DAILY_PUSH_ENABLED === '1', marketingEnabled: this.env.MARKETING_PUSH_ENABLED === '1',
        digestEnabled: this.env.DIGEST_PUSH_ENABLED === '1', digestDays: ['Wednesday', 'Sunday'], digestHour: 18,
        dailyTips: { policyVersion: 5, consentVersion: 3, hour: 9, maxPerDay: 1,
          adaptiveWindows: ['08:30–09:00', '10:30–11:30', '16:30–18:00'], sundayRecap: '18:00–19:00' },
        marketingDays: ['Monday', 'Wednesday', 'Friday'], timeZone: 'Europe/Vienna', hour: 9,
        apnsReady: this.ready('apns'), fcmReady: this.ready('fcm'),
        silvester2026: { day: SILVESTER_DAY, dealId: SILVESTER_DEAL,
          deliveries: this.rows(`SELECT d.state, d.status, COUNT(*) AS count FROM alert_history h
            JOIN deliveries d ON d.device=h.device AND d.day=h.slot
            WHERE h.slot=? AND h.deal=? GROUP BY d.state, d.status`, SILVESTER_DAY, SILVESTER_DEAL) },
        devices: this.rows('SELECT provider, enabled, COUNT(*) AS count FROM devices GROUP BY provider, enabled'),
        audiences: this.rows(`SELECT provider, enabled,
          CASE WHEN json_extract(record, '$.plan') IN ('free', 'pro', 'plus') THEN json_extract(record, '$.plan') ELSE 'unknown' END AS plan,
          CASE WHEN json_extract(record, '$.environment') IN ('production', 'sandbox', 'development') THEN json_extract(record, '$.environment') ELSE 'unknown' END AS environment,
          CASE WHEN json_extract(record, '$.policyVersion') IN (1, 2, 3, 4, 5) THEN json_extract(record, '$.policyVersion') ELSE 0 END AS policyVersion,
          COUNT(*) AS count FROM devices GROUP BY provider, enabled, plan, environment, policyVersion`),
        deliveries: this.rows('SELECT day, state, status, COUNT(*) AS count FROM deliveries GROUP BY day, state, status ORDER BY day DESC LIMIT 40') });
    }
    if (path === '/preview') {
      const source = await this.loadSource();
      const history = this.recentCampaigns(this.now());
      const recentDaily = history.filter(x => (x.audience || x.type || 'daily_deal') === 'daily_deal').map(x => x.deal.id);
      const deal = pickDailyPush(source.feed, source.state, [], this.now(), source.featured);
      const snapshot = editorialSource(source, this.now());
      const preview = type => {
        const campaign = selectEditorial(snapshot, type, history, this.now());
        if (!campaign) return { dealIds: [], message: null };
        return { kind: campaign.kind, dealIds: (campaign.deals || [campaign.deal]).map(d => d.id),
          message: campaignMessage(campaign) };
      };
      const marketing = preview('marketing_deal');
      const digests = Object.fromEntries(digestTypes.map(type => [type, preview(type)]));
      return json({ ok: true, eligible: eligiblePushDeals(source.feed, source.state, this.now()).length,
        dealId: deal?.id || null, message: deal ? dailyMessage(deal) : null,
        dailyDecision: dailyPushDecision(source.feed, source.state, recentDaily, this.now(), source.featured),
        marketingDealId: marketing.dealIds[0] || null, digests,
        dailyTips: { free: preview('daily_tip'), pro: preview('daily_tip_pro') }, sends: 0 });
    }
    if (path === '/tick') {
      if (this.activeWindow()) await this.ctx.storage.setAlarm(this.now() + 1);
      return json({ ok: true });
    }
    return new Response('Not found', { status: 404 });
  }
  enabled() { return this.env.DAILY_PUSH_ENABLED === '1' || this.env.MARKETING_PUSH_ENABLED === '1'; }
  ordinaryWindow() {
    const slot = pushSlot(this.now());
    if (slot === 'daily' && this.enabled()) return true;
    return slot === 'digest' && this.env.DIGEST_PUSH_ENABLED === '1' && this.env.MARKETING_PUSH_ENABLED === '1';
  }
  activeWindow() {
    // Both /tick and alarm() must wake for timed-only installations, even
    // after the last page of personal profiles has already been processed.
    const now = this.now();
    return this.ordinaryWindow() || this.personalPage(now, 1).length > 0 || this.timedPage(now, 1).length > 0;
  }
  async alarm() {
    if (!this.activeWindow()) return;
    try { await this.deliverBatch(); }
    catch {
      // A failed source fetch never turns into a notification using stale cached content.
      // Personal-only hours wait for the next regular quarter-hour tick.
      if (this.ordinaryWindow()) await this.ctx.storage.setAlarm(this.now() + 60000);
      console.warn('daily_push_batch_failed');
    }
  }
  recentCampaigns(now) {
    const { day } = viennaClock(now);
    return this.rows('SELECT record FROM campaigns WHERE created > ?', now - 7 * DAY)
      .map(x => JSON.parse(x.record)).filter(c => c.day !== day);
  }
  // Only installations waiting for a filtered result may cause an off-hour
  // read. Use the existing scheduler. An empty page never hits the network.
  personalPage(now, capacity) {
    const { day, hour } = viennaClock(now);
    if (!this.sql || capacity < 1 || hour < 9 || hour >= 21 || this.env.MARKETING_PUSH_ENABLED !== '1') return [];
    const slot = Math.floor(now / 900000);
    return this.rows(`SELECT d.id,d.record FROM devices d
      LEFT JOIN deliveries first ON first.device=d.id AND first.day=?
      WHERE d.enabled=1 AND d.updated>? AND json_extract(d.record, '$.personalAlerts') IS NOT NULL
      AND d.id > COALESCE((SELECT lastID FROM alert_page WHERE singleton=1 AND slot=?), '')
      AND json_extract(d.record, '$.environment')='production'
      AND json_extract(d.record, '$.personalAlerts.startHour')<=?
      AND json_extract(d.record, '$.personalAlerts.endHour')>?
      AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.device=d.id AND x.day IN (?,?) AND x.state IN ('attempting','unknown','accepted'))
      AND (first.device IS NULL OR first.state IN ${skipped} OR (first.state='accepted' AND json_extract(d.record, '$.personalAlerts.extra')=1
        AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.day=? AND x.device=d.id)
        AND EXISTS (SELECT 1 FROM alert_history h WHERE h.device=d.id AND h.slot=? AND h.attempted<=?)))
      ORDER BY d.id LIMIT ?`, day, now - 30 * DAY, slot, hour, hour, day + ':digest', day + ':one-time-concert',
      day + ':extra', day, now - 900000, capacity);
  }

  // The existing quarter-hour tick drives both routes. A separate cursor lets
  // a waiting installation defer a tip without blocking the next page or
  // creating a second claim. No network request when nobody is waiting.
  timedPage(now, capacity) {
    if (!this.sql || capacity < 1 || this.env.MARKETING_PUSH_ENABLED !== '1') return [];
    const clock = timedWindow(now);
    if (!clock) return [];
    const { day, start, sunday, bucket } = clock;
    return this.rows(`SELECT d.id,d.record FROM devices d
      WHERE d.enabled=1 AND d.updated>? AND json_extract(d.record, '$.adaptiveTiming')=1
      AND json_extract(d.record, '$.personalAlerts') IS NULL
      AND json_extract(d.record, '$.environment')='production'
      AND d.id > COALESCE((SELECT lastID FROM alert_page WHERE singleton=2 AND slot=?), '')
      AND (? OR json_extract(d.record,'$.trialUntil')>? OR (? AND json_extract(d.record,'$.dailyEnabled')=1))
      AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.device=d.id AND x.day IN (?,?,?,?)
        AND x.state NOT IN ${skipped})
      ORDER BY d.id LIMIT ?`, now - 30 * DAY, bucket, Number(!sunday && start !== PRO_MORNING || start === RECAP), now,
      Number(start === PRO_MORNING), day, day + ':digest', day + ':extra', day + ':one-time-concert', capacity);
  }

  offerKey(deal) {
    // Coupons from one merchant can share a landing page. Keep numbers,
    // decimal separators and offer symbols such as +, % and € significant.
    const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
      .replace(/ß/g, 'ss').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
      .replace(/\s*([+%€])\s*/gu, '$1').replace(/\s+/gu, ' ').trim().replace(/[!.]+$/u, '').trim();
    const brand = normalize(deal?.brand), title = normalize(deal?.title);
    return brand && title ? JSON.stringify([brand, title]) : null;
  }

  offerHistory(device, now) {
    // Seven rolling days cover every dispatch window of a Monday-Sunday
    // Vienna week and also prevent a Sunday/Monday repeat.
    return this.rows(`SELECT h.slot,h.deal,h.attempted,o.offer FROM alert_history h
      LEFT JOIN alert_offers o ON o.deal=h.deal AND o.attempted=h.attempted
      WHERE h.device=? AND h.attempted>?`, device, now - 7 * DAY);
  }

  recentIds(history, candidates) {
    const ids = new Set(history.map(h => h.deal));
    const offers = new Set(history.map(h => h.offer).filter(Boolean));
    // A pre-upgrade receipt has only an ID. Match it to the current feed
    // when possible, and keep checking that ID even after a title edit.
    for (const deal of candidates) {
      if (ids.has(deal.id)) {
        const key = this.offerKey(deal);
        if (key) offers.add(key);
      }
    }
    if (offers.size) for (const deal of candidates) {
      if (offers.has(this.offerKey(deal))) ids.add(deal.id);
    }
    return [...ids];
  }

  async deliverChoice(row, device, choices, raw, now, personal, timing = null) {
    const { day, hour } = viennaClock(now);
    const prefs = device.personalAlerts;
    if (personal && (!acceptsPersonal(device, hour, now) || this.env.MARKETING_PUSH_ENABLED !== '1')) return;
    if (device.environment !== 'production' || !this.ready(device.provider)) return;
    const history = this.offerHistory(row.id, now);
    const first = history.find(h => h.slot === day);
    if (first && (!personal || !prefs.extra || now - first.attempted < 900000 ||
      this.rows('SELECT state FROM deliveries WHERE day=? AND device=?', day, row.id)[0]?.state !== 'accepted')) return;
    const since = first ? Math.max(first.attempted, prefs.consentAt, now - 45 * 60000) : null;
    const allowed = this.env.DAILY_PUSH_ENABLED === '1' ? device : { ...device, dailyEnabled: false };
    const recent = this.recentIds(history, choices?.rows.map(r => r.deal) || []);
    // Re-registration, clock changes, retries and token rotations must not
    // cause a second first-day tip. The existing claim history also records
    // rejected and uncertain attempts, across midnight and service restarts.
    const trial = !first && device.trialUntil > now && device.trialUntil <= now + DAY &&
      !history.some(h => h.attempted >= device.trialUntil - DAY);
    if (timing) {
      if (!choices || device.policyVersion !== 5 || device.adaptiveTiming !== true ||
          device.personalAlerts || !device.enabled || device.marketingEnabled !== true ||
          device.consentVersion !== 3 || !(device.consentAt > 0 && device.consentAt <= now + 300000) ||
          !['free', 'pro', 'plus'].includes(device.plan) || this.env.MARKETING_PUSH_ENABLED !== '1') return;
      if (timing.start === RECAP) {
        // Sunday recap is a daily tip, never a second digest. Reuse the
        // existing ranking and only consider already validated public food.
        const ids = new Set(choices.rows.filter(r => r.deal.id !== choices.dailyId &&
          r.deal.id !== choices.cachedId && suitableForRecap(r, day)).map(r => r.deal.id));
        const deals = raw.feed.deals.filter(d => ids.has(d?.id));
        const picks = pickDigestDeals({ ...raw.feed, deals }, raw.state, recent, now, 'weekly_digest');
        if (picks.length) await this.claimAndSend(row, device, { day, type: 'daily_tip', kind: 'recap',
          deal: picks[0], deals: picks, expires: timing.expires }, day);
        return;
      }
      choices = timedChoices(choices, timing, allowed, trial, recent);
    } else if (personal && device.adaptiveTiming) {
      choices = personalChoices(choices, prefs, now, Boolean(first));
    }
    const meal = trial && chooseAlert(choices, allowed, recent, now, null, { firstMeal: true });
    const ordinary = meal || chooseAlert(choices, allowed, recent, now, since);
    const candidates = !personal && !meal && silvesterChoices(choices, allowed, ordinary, day, hour, timing);
    const event = candidates && chooseAlert(candidates, allowed, recent, now);
    if (event && timing && timing.start !== 10 * 60 + 30) return;
    const choice = event || ordinary;
    if (!choice) {
      // Filtered profiles keep looking until endHour. No generic fallback.
      if (!personal && !timing) this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', day, row.id, 'no_current_deal', 0);
      return;
    }
    const daily = !personal && allowed.dailyEnabled && raw.featured?.dealId === choice.deal.id;
    if (timing && !daily && !tipDue(choice, timing, meal)) return;
    const campaign = {
      ...choice, day, expires: Math.min(timing?.expires ?? (Math.floor(now / 3600000) + 1) * 3600000, meal ? device.trialUntil : Infinity),
      type: personal ? (first ? 'personal_alert' : 'personal_tip') : (daily ? 'daily_deal' : 'daily_tip'),
      kind: event ? 'silvester_2026' : meal ? 'first_meal' : personal ? 'personal' : (daily ? 'daily' : 'highlight'),
      ...(personal ? { profileId: prefs.id } : {}),
    };
    await this.claimAndSend(row, device, campaign, first ? day + ':extra' : day);
  }

  async claimAndSend(row, device, campaign, deliveryKey) {
    // All choices, including the former Pro-only morning path, contend for
    // the same installation/day claim. Never retry an uncertain provider send.
    const now = this.now();
    if (now >= campaign.expires || campaign.day !== viennaClock(now).day) return;
    const replaceSkipped = campaign.type === 'personal_tip' || (device.adaptiveTiming && deliveryKey === campaign.day)
      ? `DO UPDATE SET state='attempting', status=0 WHERE deliveries.state IN ${skipped}` : 'DO NOTHING';
    const claimed = this.ctx.storage.transactionSync(() => {
      // Last check shared by APNs, FCM, all consent versions and extra
      // alerts. Reserve every member before starting any network request.
      const history = this.offerHistory(row.id, now);
      const deals = campaign.deals || [campaign.deal];
      const seen = new Set(this.recentIds(history, deals));
      const names = new Set();
      const fresh = deals.filter(deal => {
        const key = this.offerKey(deal);
        if (seen.has(deal.id) || (key && names.has(key))) return false;
        seen.add(deal.id);
        if (key) names.add(key);
        return true;
      });
      const extra = deliveryKey === campaign.day + ':extra';
      const slotTaken = history.some(h => extra ? h.slot === deliveryKey : h.slot.slice(0, 10) === campaign.day);
      if (!fresh.length || slotTaken) {
        this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id, 'repeat_suppressed', 0);
        return false;
      }
      if (campaign.deals) campaign = { ...campaign, deal: fresh[0], deals: fresh };
      const claim = this.rows(`INSERT INTO deliveries VALUES (?, ?, 'attempting', 0)
        ON CONFLICT(day,device) ${replaceSkipped} RETURNING device`, deliveryKey, row.id);
      if (!claim.length) return false;
      if (device.trialUntil) {
        this.sql.exec("UPDATE devices SET record=json_remove(record, '$.trialUntil') WHERE id=?", row.id);
      }
      for (const deal of fresh) {
        this.sql.exec('INSERT INTO alert_history VALUES (?, ?, ?, ?)', row.id, deliveryKey, deal.id, now);
        const key = this.offerKey(deal);
        if (key) this.sql.exec('INSERT OR IGNORE INTO alert_offers VALUES (?, ?, ?)', deal.id, now, key);
      }
      return true;
    });
    if (!claimed) return;
    let result;
    try { result = await this.send(device, campaign); }
    catch { result = { ok: false, status: 0 }; }
    this.sql.exec('UPDATE deliveries SET state = ?, status = ? WHERE day = ? AND device = ?',
      result.ok ? 'accepted' : result.status ? 'rejected' : 'unknown', result.status || 0, deliveryKey, row.id);
    if (result.invalidToken || result.status === 410 || result.reason === 'BadDeviceToken') {
      this.sql.exec(`UPDATE devices SET enabled=0, record=json_remove(record, '$.personalAlerts', '$.highlightDistrict', '$.trialUntil')
        WHERE id=? AND tokenHash=? AND revision=?`, row.id, row.tokenHash, row.revision);
    }
  }

  async deliverBatch() {
    const now = this.now();
    const { day } = viennaClock(now);
    const slot = pushSlot(now);
    const ordinary = Boolean(slot); // Even a disabled ordinary delivery records 'not_scheduled'.
    // Keep legacy claim keys. A previous real attempt also blocks the evening slot.
    const deliveryKey = slot === 'daily' ? day : `${day}:digest`;
    if (ordinary) {
      this.sql.exec('DELETE FROM deliveries WHERE day < ?', viennaClock(now - 35 * DAY).day);
      this.sql.exec('DELETE FROM alert_history WHERE attempted <= ?', now - 7 * DAY);
      this.sql.exec('DELETE FROM alert_offers WHERE attempted <= ?', now - 7 * DAY);
      this.sql.exec('DELETE FROM campaigns WHERE created < ?', now - 35 * DAY);
      this.sql.exec('DELETE FROM devices WHERE updated < ?', now - 60 * DAY);
    }
    const devices = ordinary ? this.rows(`SELECT id,record FROM devices d WHERE enabled = 1 AND updated > ?
      AND json_extract(record, '$.personalAlerts') IS NULL
      AND (? OR COALESCE(json_extract(record,'$.adaptiveTiming'),0) <> 1)
      AND NOT EXISTS (SELECT 1 FROM deliveries x WHERE x.device = d.id AND x.day = ?)
      ORDER BY id LIMIT 20`, now - 30 * DAY, Number(this.env.MARKETING_PUSH_ENABLED !== '1'), deliveryKey) : [];
    const personal = this.personalPage(now, 20 - devices.length);
    const timed = this.timedPage(now, 20 - devices.length - personal.length);
    const full = devices.length + personal.length + timed.length === 20;
    if (!devices.length && !personal.length && !timed.length) return;
    const needsMap = [...personal, ...devices, ...timed].some(row => {
      const d = JSON.parse(row.record);
      return d.personalAlerts?.places.length || ((slot === 'daily' || d.adaptiveTiming) && d.highlightDistrict);
    });
    const raw = await this.loadSource(needsMap, devices.length > 0);
    if (Math.floor(now / 3600000) !== Math.floor(this.now() / 3600000)) return;
    let snapshot = devices.length ? editorialSource(raw, this.now()) : null;
    let choices;
    for (const row of personal) {
      const when = this.now();
      if (Math.floor(when / 3600000) !== Math.floor(now / 3600000)) return;
      const latest = this.rows('SELECT * FROM devices WHERE id = ?', row.id)[0];
      if (!latest?.enabled || latest.updated <= when - 30 * DAY || latest.record !== row.record) continue;
      choices ??= alertChoices(raw, when);
      await this.deliverChoice(latest, JSON.parse(latest.record), choices, raw, when, true);
    }
    if (personal.length && full) {
      // Page past profiles with no match without consuming a delivery claim.
      this.sql.exec('INSERT OR REPLACE INTO alert_page VALUES (1, ?, ?)', Math.floor(now / 900000), personal.at(-1).id);
    }
    if (timed.length) {
      const timing = timedWindow(now);
      for (const row of timed) {
        const when = this.now();
        if (when >= timing.expires || timedWindow(when)?.start !== timing.start) break;
        const latest = this.rows('SELECT * FROM devices WHERE id = ?', row.id)[0];
        if (!latest?.enabled || latest.updated <= when - 30 * DAY || latest.record !== row.record) continue;
        choices ??= alertChoices(raw, when);
        await this.deliverChoice(latest, JSON.parse(latest.record), choices, raw, when, false, timing);
      }
      this.sql.exec('INSERT OR REPLACE INTO alert_page VALUES (2, ?, ?)', timing.bucket, timed.at(-1).id);
    }
    if (!devices.length) {
      if (full) await this.ctx.storage.setAlarm(this.now() + 1000);
      return;
    }
    let minute = Math.floor(this.now() / 60000);
    const history = this.recentCampaigns(now);
    const proposals = new Map();
    // Read the week's attempts once for this page, without exporting any device identifiers.
    const attempts = slot === 'digest' ? this.rows(`SELECT day, device FROM deliveries
      WHERE day >= ? AND day <= ? AND device IN (${devices.map(() => '?').join(',')})
      AND state IN ('attempting','accepted','unknown')`, snapshot.week, day + ':~', ...devices.map(d => d.id)) : [];
    for (const row of devices) {
      if (pushSlot(this.now()) !== slot || viennaClock(this.now()).day !== day) break;
      const latest = this.rows('SELECT * FROM devices WHERE id = ?', row.id)[0];
      if (!latest?.enabled || latest.updated <= this.now() - 30 * DAY) continue;
      const device = JSON.parse(latest.record);
      if (device.personalAlerts || (device.adaptiveTiming && this.env.MARKETING_PUSH_ENABLED === '1')) continue;
      const type = pushAudience(device, this.env, this.now());
      if (!type) {
        this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id, 'not_scheduled', 0);
        continue;
      }
      // A test installation or unavailable transport must not consume a real campaign's repeat window.
      if (device.environment !== 'production' || !this.ready(device.provider)) {
        this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id,
          device.environment !== 'production' ? 'test_environment' : 'transport_not_ready', 0);
        continue;
      }
      const priorOffers = this.offerHistory(row.id, this.now());
      if (slot === 'digest') {
        // Count only actual or uncertain sends. A skipped morning is not a notification.
        const previous = new Set(attempts.filter(r => r.device === row.id).map(r => r.day));
        for (const h of priorOffers) if (h.slot >= snapshot.week) previous.add(h.slot);
        const sentToday = [...previous].some(key => key.slice(0, 10) === day);
        const capped = [...previous].filter(key => key.endsWith(':digest') || key.endsWith(':one-time-concert')).length >= 2;
        if (sentToday || capped) {
          this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id,
            sentToday ? 'daily_limit' : 'weekly_limit', 0);
          continue;
        }
      }
      const when = this.now();
      if (minute !== Math.floor(when / 60000)) {
        minute = Math.floor(when / 60000);
        snapshot = editorialSource(raw, when);
        proposals.clear();
        choices = null;
      }
      if (device.policyVersion === 5 && type === 'daily_tip') {
        // A re-registration can inherit today's attempts without a delivery
        // row. Close this slot so it cannot keep occupying the first page.
        if (priorOffers.some(h => h.slot.slice(0, 10) === day)) {
          this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id, 'repeat_suppressed', 0);
          continue;
        }
        choices ??= alertChoices(raw, when);
        await this.deliverChoice(latest, device, choices, raw, when, false);
        continue;
      }
      const audience = editorialAudience(type, device, this.env);
      const campaignKey = `${day}:${audience}`;
      if (!proposals.has(audience)) {
        const existing = this.rows('SELECT record FROM campaigns WHERE day = ?', campaignKey)[0];
        let saved = existing ? JSON.parse(existing.record) : null;
        if (!existing) {
          const selection = selectEditorial(snapshot, audience, history, when);
          if (selection) {
            this.sql.exec('INSERT OR IGNORE INTO campaigns VALUES (?, ?, ?)', campaignKey, when, JSON.stringify(selection));
            saved = JSON.parse(this.rows('SELECT record FROM campaigns WHERE day = ?', campaignKey)[0].record);
          }
        }
        proposals.set(audience, saved);
      }
      const saved = proposals.get(audience);
      if (!saved) {
        const reason = type === 'daily_deal' ? dailyPushDecision(raw.feed, raw.state,
          history.filter(c => (c.audience || c.type || 'daily_deal') === 'daily_deal').map(c => c.deal.id), when, raw.featured).reason : 'no_current_deal';
        this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id, reason, 0);
        continue;
      }
      let campaign = refreshEditorial(saved, snapshot, when);
      if (!campaign) {
        this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id, 'stale_selection', 0);
        continue;
      }
      // A shared proposal may repeat a personal tip, or vice versa. Re-rank
      // for this recipient only, preserving consent, locked deals and expiry.
      const recent = this.recentIds(priorOffers,
        snapshot.weekly ? [...snapshot.eligible, snapshot.weekly.deal] : snapshot.eligible);
      if ((campaign.deals || [campaign.deal]).some(d => recent.includes(d.id))) {
        campaign = selectEditorial(snapshot, audience, history, when, recent);
        if (!campaign) {
          this.sql.exec('INSERT OR IGNORE INTO deliveries VALUES (?, ?, ?, ?)', deliveryKey, row.id, 'repeat_suppressed', 0);
          continue;
        }
      }
      await this.claimAndSend(latest, device, campaign, deliveryKey);
    }
    if (full) await this.ctx.storage.setAlarm(this.now() + 1000);
  }
}
