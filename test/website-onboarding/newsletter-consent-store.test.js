import { test } from "node:test";
import assert from "node:assert/strict";
import { speicherBereiche } from "../../src/store.js";
import { makePgTestStore } from "../pg-helpers.js";

const TENANT = "t_newsletter";

async function newsletterMitKunde() {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status, owner_name, first_name) VALUES ($1, 'active', 'Kunde N', 'Kunde')`, [TENANT]);
  return speicherBereiche(store).newsletter;
}

const isIso = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));

test("(a) frischer Tenant: NIE eingewilligt (Default false), consentAt null - kein Vorangekreuzt", async () => {
  const newsletter = await newsletterMitKunde();
  assert.deepEqual(await newsletter.tenantNewsletterConsent(TENANT), { consent: false, consentAt: null });
});

test("(b) unbekannter Tenant: lesend fail-closed 'nicht eingewilligt' (nie undefined)", async () => {
  const newsletter = await newsletterMitKunde();
  assert.deepEqual(await newsletter.tenantNewsletterConsent("t_unknown"), { consent: false, consentAt: null });
});

test("(c) Einwilligen (true) -> consent true + ISO-Zeitstempel gesetzt", async () => {
  const newsletter = await newsletterMitKunde();
  await newsletter.setNewsletterConsent(TENANT, true);
  const view = await newsletter.tenantNewsletterConsent(TENANT);
  assert.equal(view.consent, true);
  assert.ok(isIso(view.consentAt), "consentAt ist eine ISO-Zeit");
});

test("(d) Widerruf (false) NACH Einwilligung -> consent false + Zeitstempel bleibt gesetzt (kein Set-once)", async () => {
  const newsletter = await newsletterMitKunde();
  await newsletter.setNewsletterConsent(TENANT, true);

  await newsletter.setNewsletterConsent(TENANT, false);
  const view = await newsletter.tenantNewsletterConsent(TENANT);
  assert.equal(view.consent, false, "Widerruf persistiert");
  assert.ok(isIso(view.consentAt), "consentAt bleibt eine ISO-Zeit");
});

test("(e) erneutes Einwilligen NACH Widerruf -> wieder true, Zeitstempel erneut gesetzt", async () => {
  const newsletter = await newsletterMitKunde();
  await newsletter.setNewsletterConsent(TENANT, true);
  await newsletter.setNewsletterConsent(TENANT, false);
  await newsletter.setNewsletterConsent(TENANT, true);
  const view = await newsletter.tenantNewsletterConsent(TENANT);
  assert.equal(view.consent, true);
  assert.ok(isIso(view.consentAt));
});

test("(f) ungueltiger Wert (String/Zahl/undefined/null) -> Fehler, die Zustimmung bleibt fail-closed unveraendert", async () => {
  const newsletter = await newsletterMitKunde();
  for (const bad of ["true", 1, 0, undefined, null, {}, []]) {
    await assert.rejects(newsletter.setNewsletterConsent(TENANT, bad), /boolean/);
  }
  assert.deepEqual(await newsletter.tenantNewsletterConsent(TENANT), { consent: false, consentAt: null });
});

test("(g) unbekannter Tenant -> setNewsletterConsent wirft (kein stilles No-Op)", async () => {
  const newsletter = await newsletterMitKunde();
  await assert.rejects(newsletter.setNewsletterConsent("t_does_not_exist", true), /nicht gefunden/);
});
