import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, mock } from "node:test";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const [{ config }, { wireWebLogin }, { makePgTestStore, warteBis }] = await importNachUmgebung(
  {},
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../pg-helpers.js"),
);
const { makeStripeStub } = await import("../helpers.js");

Object.assign(config.billing, { stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS });
Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosManagementApiKey: "" });
const withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);

const ZEITGRENZE_MS = 60_000;
const ABGLEICH = "abgleich";

const leereStripeListen = async () => Response.json({ object: "list", data: [], has_more: false });

function abgleichAttrappe() {
  const stand = { aufrufe: [], aenderungen: new EventEmitter() };
  stand.abgleichen = async (abhaengigkeiten) => {
    stand.aufrufe.push(abhaengigkeiten);
    stand.aenderungen.emit("aenderung");
  };
  return stand;
}

async function mitWebLogin(t, anrufAbschluss, lauf) {
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, () => {}));
  try {
    await withStripeStub(leereStripeListen, async () => {
      const pg = await makePgTestStore();
      const anrufeGelesen = { anzahl: 0, aenderungen: new EventEmitter() };
      const lies = pg.store.aktiveAnrufeAlle;
      mock.method(pg.store, "aktiveAnrufeAlle", async (...argumente) => {
        anrufeGelesen.anzahl += 1;
        anrufeGelesen.aenderungen.emit("aenderung");
        return lies(...argumente);
      });
      const plaene = [];
      const { zeitplaeneAnmelden } = await wireWebLogin({
        sendeAlarm: () => {},
        app: express(),
        config,
        store: pg.store,
        audit: () => {},
        provision: async () => ({ ok: true, wert: { reason: "queued" } }),
        createPortalRunner: () => pg.runner,
        stripeWebhookPath: "/webhooks/stripe",
        appPath: "/app",
        messaging: () => ({ sendSms: async () => {} }),
        zeitplan: { plane: async (name, intervallMs, auftrag) => plaene.push({ name, auftrag }) },
        anrufAbschluss,
      });
      await zeitplaeneAnmelden();
      const plan = plaene.find(({ name }) => name === ABGLEICH);
      assert.ok(plan, "zeitplaeneAnmelden meldet den Zeitplan abgleich an");
      await lauf({ pg, plan, anrufeGelesen });
      await pg.store.drainFlushes();
    });
  } finally {
    for (const m of stumm) m.mock.restore();
  }
}

test("Anruf-Abgleich: ein Lauf des Abgleichs ruft das abgleichen aus anrufAbschluss genau einmal, mit logger, leseGespraech und den Abschlusswegen samt store", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = abgleichAttrappe();
  const leseGespraech = async () => null;
  const wege = { finishCall: async () => {}, terminateAndBillCall: async () => {}, billThunk: () => async () => {} };
  await mitWebLogin(t, { leseGespraech, wege, abgleichen: attrappe.abgleichen }, async ({ pg, plan, anrufeGelesen }) => {
    await warteBis(
      t,
      { quellen: [attrappe.aenderungen, anrufeGelesen.aenderungen] },
      () => attrappe.aufrufe.length >= 1 || anrufeGelesen.anzahl >= 1,
    );
    assert.equal(
      attrappe.aufrufe.length,
      1,
      "schon der sofortige Lauf des Abgleichs gleicht die Anrufe über abgleichen aus anrufAbschluss ab, nicht über eine selbst importierte Funktion",
    );
    attrappe.aufrufe.splice(0);
    await plan.auftrag.lauf();
    assert.equal(attrappe.aufrufe.length, 1, "der festgelegte Lauf des Abgleichs ruft abgleichen genau einmal");
    const [{ logger, leseGespraech: gelesen, wege: uebergeben }] = attrappe.aufrufe;
    assert.equal(typeof logger?.warn, "function", "abgleichen bekommt einen logger mit warn");
    assert.equal(gelesen, leseGespraech, "abgleichen bekommt leseGespraech aus anrufAbschluss");
    assert.equal(uebergeben.store, pg.store, "die Abschlusswege enthalten den store des Dienstes");
    for (const [name, weg] of Object.entries(wege)) {
      assert.equal(uebergeben[name], weg, `die Abschlusswege enthalten ${name} aus anrufAbschluss`);
    }
  });
});

test("Anruf-Abgleich: ohne anrufAbschluss läuft der Abgleich durch, ohne Anrufe abzugleichen und ohne Fehler im Schritt anrufe", { timeout: ZEITGRENZE_MS }, async (t) => {
  const warnungen = [];
  await mitWebLogin(t, undefined, async ({ plan }) => {
    const warn = mock.method(console, "warn", (...teile) => warnungen.push(teile.map(String).join(" ")));
    try {
      await plan.auftrag.lauf();
    } finally {
      warn.mock.restore();
    }
  });
  assert.deepEqual(
    warnungen.filter((zeile) => zeile.startsWith("[abgleich] anrufe")),
    [],
    "ohne anrufAbschluss hat der Schritt anrufe keine Wirkung und keinen Fehler",
  );
});
