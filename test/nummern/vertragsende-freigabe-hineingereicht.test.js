import { mock, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { config } from "../../src/config.ts";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";

const KUNDE = "t_vertragsende_hineingereicht";
const VERTRAGSENDE_LAUF = "contract-end";
const NUMMERN_ABGLEICH_LAUF = "abgleich-nummern";
const TAG_MS = 24 * 60 * 60 * 1000;

function logMitschreiben(t) {
  const zeilen = [];
  const mitschreiben = (...teile) => zeilen.push(teile.map(String).join(" "));
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, mitschreiben));
  t.after(() => {
    for (const attrappe of stumm) attrappe.mock.restore();
  });
  return zeilen;
}

function freigabeAttrappe() {
  const aufrufe = { fehlgeschlagene: [], freigaben: [] };
  const registrare = [];
  return {
    aufrufe,
    registrare,
    freigabe: {
      gebeFehlgeschlageneNummernFrei: async (_store, tenantId) => {
        aufrufe.fehlgeschlagene.push(tenantId);
      },
      releaseTenantNumbersOnErase: async ({ tenantId, sipRegistrar }) => {
        aufrufe.freigaben.push(tenantId);
        registrare.push(sipRegistrar);
        return { aborted: 0 };
      },
    },
  };
}

async function hermesStarten(t, nummern, zustand = KUNDENZUSTAND.BEENDET) {
  const log = logMitschreiben(t);
  const { store, db, runner } = await makePgTestStore();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING`, [KUNDE]);
  await store.init();
  const plaene = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: { ...config, ...webLoginBasisKonfiguration("https://api.workos.test"), telephony: config.telephony },
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, intervallMs, lauf) => plaene.push({ name, intervallMs, lauf }) },
    ...(nummern ? { nummern } : {}),
  });
  await zeitplaeneAnmelden();
  await store.setTenantSubscription(KUNDE, { dauerhaft: true, zustand });
  await store.setContractEndCleanupPending(KUNDE, { numberReleasePending: true });
  await store.drainFlushes();
  const planVon = (name) => plaene.find((eintrag) => eintrag.name === name);
  return {
    log,
    planVon,
    lauf: (name) => planVon(name).lauf.lauf(),
    freigabeOffen: async () => (await store.tenantsPendingContractEndCleanup()).some((eintrag) => eintrag.id === KUNDE),
  };
}

test("Vertragsende: der Lauf contract-end gibt die Nummern über die hineingereichte Freigabe frei", async (t) => {
  const { aufrufe, freigabe } = freigabeAttrappe();
  const hermes = await hermesStarten(t, { freigabe, abgleich: async () => {} });

  await hermes.lauf(VERTRAGSENDE_LAUF);

  assert.deepEqual(aufrufe.freigaben, [KUNDE], "der Lauf contract-end ruft die hineingereichte Freigabe für den Mandanten mit beendetem Vertrag");
  assert.deepEqual(aufrufe.fehlgeschlagene, [KUNDE], "der Lauf contract-end gibt auch die fehlgeschlagenen Käufe über die hineingereichte Freigabe frei");
  assert.equal(await hermes.freigabeOffen(), false, "nach gelungener Freigabe ist kein Vermerk mehr offen");
});

test("Vertragsende: der Lauf contract-end reicht die hineingereichte Nummernregistrierung an die Freigabe weiter", async (t) => {
  const { registrare, freigabe } = freigabeAttrappe();
  const sipRegistrar = { removeRegistration: async () => ({ accepted: true, status: 200 }) };
  const hermes = await hermesStarten(t, { freigabe, abgleich: async () => {}, sipRegistrar });

  await hermes.lauf(VERTRAGSENDE_LAUF);

  assert.equal(registrare.length, 1, "der Lauf contract-end ruft die Freigabe genau einmal");
  assert.equal(
    registrare[0],
    sipRegistrar,
    "die Freigabe bekommt genau die hineingereichte Nummernregistrierung; ohne sie bleibt die Registrierung bei ElevenLabs liegen",
  );
});

test("Vertragsende: fehlt die hineingereichte Freigabe, bleibt die Freigabe offen mit Warnung", async (t) => {
  const hermes = await hermesStarten(t, undefined);

  await hermes.lauf(VERTRAGSENDE_LAUF);

  assert.equal(await hermes.freigabeOffen(), true, "ohne hineingereichte Freigabe bleibt numberReleasePending: true");
  const warnung = hermes.log.filter((zeile) => zeile.includes("[contract-end]") && zeile.includes("Freigabe offen"));
  assert.equal(warnung.length, 1, `erwartet genau eine Warnung „[contract-end] … Freigabe offen“, bekommen: ${JSON.stringify(hermes.log)}`);
});

test("Vertragsende: bei laufendem Vertrag ruft der Lauf contract-end die hineingereichte Freigabe nicht", async (t) => {
  const { aufrufe, freigabe } = freigabeAttrappe();
  const hermes = await hermesStarten(t, { freigabe, abgleich: async () => {} }, KUNDENZUSTAND.AKTIV);

  await hermes.lauf(VERTRAGSENDE_LAUF);

  assert.deepEqual(aufrufe, { fehlgeschlagene: [], freigaben: [] }, "ohne Vertragsende wird keine Nummer freigegeben");
});

test("Tageslauf: abgleich-nummern ist täglich ohne Lauf beim Start geplant und ruft den hineingereichten Abgleich", async (t) => {
  const abgleiche = [];
  const { freigabe } = freigabeAttrappe();
  const hermes = await hermesStarten(t, { freigabe, abgleich: async (abhaengigkeiten) => abgleiche.push(abhaengigkeiten) });

  assert.equal(hermes.planVon(NUMMERN_ABGLEICH_LAUF)?.intervallMs, TAG_MS, "abgleich-nummern läuft alle 24 h");
  assert.equal(abgleiche.length, 0, "abgleich-nummern läuft nicht beim Start");

  await hermes.lauf(NUMMERN_ABGLEICH_LAUF);

  assert.equal(abgleiche.length, 1, "der Lauf abgleich-nummern ruft den hineingereichten Abgleich genau einmal");
});

test("Tageslauf: fehlt der hineingereichte Abgleich, ist abgleich-nummern trotzdem geplant und sein Lauf liefert ein erfülltes Promise mit Warnung", async (t) => {
  const hermes = await hermesStarten(t, undefined);
  const plan = hermes.planVon(NUMMERN_ABGLEICH_LAUF);
  assert.equal(plan?.intervallMs, TAG_MS, "abgleich-nummern ist auch ohne hineingereichten Abgleich alle 24 h geplant");

  const ergebnis = plan.lauf.lauf();

  assert.ok(ergebnis instanceof Promise, "der Lauf abgleich-nummern liefert ohne hineingereichten Abgleich ein Promise, damit lauf().catch(…) nicht wirft");
  await assert.doesNotReject(ergebnis, "das Promise des Laufs ohne hineingereichten Abgleich ist erfüllt");
  const warnung = hermes.log.filter((zeile) => zeile.includes("[abgleich-nummern]"));
  assert.equal(warnung.length, 1, `erwartet genau eine Warnung „[abgleich-nummern] …“, bekommen: ${JSON.stringify(hermes.log)}`);
});
