import test from "node:test";
import assert from "node:assert/strict";

import {
  analyticsDays,
  sanitizeAnalyticsEvent,
  sanitizeAnalyticsProperties,
} from "../src/index.js";

test("sanitizes an allowed analytics event without retaining free-form values", () => {
  const event = sanitizeAnalyticsEvent({
    eventId: "8d62cd84-2ac0-48c8-88f8-23f0c32769e4",
    name: "deal_opened",
    occurredAt: "2026-08-24T12:00:00.000Z",
    anonymousId: "33af6776-7264-4532-8268-7804bb659a6e",
    platform: "ios",
    appVersion: "1.25",
    build: "57",
    plan: "plus",
    properties: {
      dealId: "omv-sunset-2026",
      category: "Kaffee & Kuchen",
      title: "This must never be stored",
      durationMs: 1234.6,
      fromCache: false,
    },
  }, Date.parse("2026-08-24T12:01:00.000Z"));

  assert.equal(event.name, "deal_opened");
  assert.equal(event.plan, "plus");
  assert.deepEqual(event.properties, {
    category: "kaffeekuchen",
    dealId: "omv-sunset-2026",
    durationMs: 1235,
    fromCache: false,
  });
  assert.equal("title" in event.properties, false);
});

test("rejects unknown events and malformed identifiers", () => {
  assert.equal(sanitizeAnalyticsEvent({
    eventId: "event-0001",
    name: "screen_recording",
    anonymousId: "installation-1",
    platform: "ios",
  }), null);
  assert.equal(sanitizeAnalyticsEvent({
    eventId: "event 0001",
    name: "app_open",
    anonymousId: "installation-1",
    platform: "ios",
  }), null);
  assert.equal(sanitizeAnalyticsEvent({
    eventId: "event-1",
    name: "app_open",
    anonymousId: "",
    platform: "android",
  }), null);
});

test("bounds numeric properties and returns UTC summary days", () => {
  assert.deepEqual(sanitizeAnalyticsProperties({
    durationMs: 999999,
    dealCount: -2,
    count: 10.4,
  }), {
    durationMs: 120000,
    dealCount: 0,
    count: 10,
  });
  assert.deepEqual(
    analyticsDays(3, new Date("2026-01-01T01:00:00.000Z")),
    ["2026-01-01", "2025-12-31", "2025-12-30"],
  );
});

test("accepts only client funnel names and actual bounded terms, without financial or identifying fields", () => {
  const properties = { surface: "first_launch", variant: "legacy_food", method: "monthly",
    productId: "com.stefanataalla.freefinderwien.premium.monthly", trialEligibility: "offered",
    trialDuration: "P7D", purchaseProvider: "app_store" };
  const make = (name, overrides = {}, platform = "ios") => sanitizeAnalyticsEvent({
    eventId: "test-event-001", anonymousId: "test-install-001", platform, name, properties: { ...properties, ...overrides },
  });
  for (const name of ["paywall_viewed", "plan_selected", "checkout_started", "checkout_failed", "checkout_pending",
    "checkout_cancelled", "client_trial_started", "client_purchase_completed"]) {
    assert.deepEqual(make(name, { token: "secret", purchaseToken: "secret", source: "free text" }).properties, properties);
  }
  for (const name of ["first_payment", "verified_trial_started", "renewal", "subscription_cancelled"]) assert.equal(make(name), null);
  assert.equal(make("checkout_started", { trialDuration: "watch me" }), null);
  assert.equal(make("checkout_started", { productId: "person@example.org" }), null);
  assert.equal(make("checkout_started", { method: "yearly" }), null);
  assert.equal(make("client_trial_started", { purchaseProvider: "google_play", productId: "freefinder.pro.monthly" }, "android"), null);
  assert.ok(make("client_purchase_completed", { purchaseProvider: "google_play", productId: "freefinder.pro.monthly" }, "android"));
  assert.ok(make("paywall_viewed", { trialDuration: "unknown", trialEligibility: "unknown" }));
  assert.ok(make("checkout_started", { trialDuration: "none", trialEligibility: "not_offered" }));
  assert.equal(make("checkout_started", { trialDuration: "P7D", trialEligibility: "not_offered" }), null);
  const old = sanitizeAnalyticsEvent({ eventId: "old-event-0001", anonymousId: "old-user-001", platform: "ios",
    name: "paywall_viewed", properties: { surface: "premium_sheet" } });
  assert.deepEqual(old.properties, { surface: "premium_sheet" });
});

test("HTTP intake replay and authenticated summary separate historical starts from consented client stages", async () => {
  const { HotDataLedger } = await import("../src/index.js");
  const values = new Map();
  const env = { MERCHANT_API_SECRET: "fixture-secret", MERCHANT_CAMPAIGNS: {
    async get(key, format) { const raw = values.get(key); return raw && format === "json" ? JSON.parse(raw) : raw ?? null; },
    async put(key, value) { values.set(key, value); },
    async list({ prefix }) { return { keys: [...values.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; },
  } };
  const dispatch = (path, options) => HotDataLedger.prototype.handle(new Request("https://fixture.invalid" + path, options), env);
  const props = { surface: "first_launch", variant: "legacy_food", method: "monthly",
    productId: "com.stefanataalla.freefinderwien.premium.monthly", trialEligibility: "offered",
    trialDuration: "P7D", purchaseProvider: "app_store" };
  const events = ["subscription_started", "trial_started", "paywall_viewed", "paywall_viewed",
    "checkout_started", "client_trial_started"].map((name, i) => ({ name, eventId: `test-stage-${i}`,
    anonymousId: "test-install-001", platform: "ios", properties: i < 3 ? { surface: "first_launch" } : props }));
  const post = () => dispatch("/api/analytics/events", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ events }) }).then(r => r.json());
  assert.equal((await post()).accepted, 6);
  assert.equal((await post()).duplicate, 6);
  assert.equal((await dispatch("/api/analytics/summary")).status, 401);
  const report = await (await dispatch("/api/analytics/summary?days=1", { headers: { "x-freefinder-merchant-secret": "fixture-secret" } })).json();
  assert.equal(report.totals.byEvent.paywall_viewed, 2);
  assert.equal(report.totals.byEvent.subscription_started, 1);
  assert.equal(report.clientSubscriptionFunnel.source, "client_reported");
  assert.equal(report.clientSubscriptionFunnel.groups.length, 1);
  assert.deepEqual(report.clientSubscriptionFunnel.groups[0].byEvent,
    { paywall_viewed: 1, checkout_started: 1, client_trial_started: 1 });
});
