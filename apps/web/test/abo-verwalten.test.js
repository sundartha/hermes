import { test } from "node:test";
import assert from "node:assert/strict";

import * as api from "../src/lib/api.js";
import * as subscribe from "../src/lib/subscribe.js";
import { withLang } from "./lang-helper.js";

const PORTAL_PFAD = "/api/self-service/billing/portal";

test("Abo verwalten: der Link zeigt auf die Portal-Route des Servers", () => {
  assert.equal(api.BILLING_PORTAL_PATH, PORTAL_PFAD, "api.js nennt den Pfad der Portal-Route als BILLING_PORTAL_PATH");
});

test("Abo verwalten: Beschriftung deutsch und englisch", () => {
  assert.equal(typeof subscribe.manageSubscriptionLabel, "function", "subscribe.js liefert manageSubscriptionLabel()");
  withLang("de", () => assert.equal(subscribe.manageSubscriptionLabel(), "Abo verwalten"));
  withLang("en", () => assert.equal(subscribe.manageSubscriptionLabel(), "Manage subscription"));
});

const SICHTBARKEIT = [
  { zustand: "aktiv", sichtbar: true },
  { zustand: "zahlung_offen", sichtbar: true },
  { zustand: "beendet", sichtbar: false },
  { zustand: "ohne_abo", sichtbar: false },
  { zustand: null, sichtbar: false },
  { zustand: undefined, sichtbar: false },
];

for (const { zustand, sichtbar } of SICHTBARKEIT) {
  test(`Abo verwalten: Link bei Zustand ${zustand} ${sichtbar ? "sichtbar" : "verborgen"}`, () => {
    assert.equal(typeof subscribe.showsPortalLink, "function", "subscribe.js liefert showsPortalLink(zustand)");
    assert.equal(subscribe.showsPortalLink(zustand), sichtbar, `Zustand ${zustand}: Link ${sichtbar ? "sichtbar" : "verborgen"} erwartet`);
  });
}
