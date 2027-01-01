import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";

const KUNDE = "cus_gespeicherter_stand";
const GELESEN = "2026-12-29 18:00:00.000002+00";
const PROFIL = Object.freeze({ provisioned: true, reason: null, keys: 3 });

const { store, db } = await makePgTestStore();
const { stripeAbgleich } = store;

beforeEach(() => db.query("DELETE FROM stripe_kunde_abgleich"));

for (const { fall, ergebnis } of [
  {
    fall: "Die Nummer blieb aus, der Grund steht als Text da",
    ergebnis: { ergebnis: "aktiv", stripeFehler: false, aktivierung: { activated: false, provisioned: { ok: false, fehler: "tenant_cap" }, profile: PROFIL } },
  },
  {
    fall: "Die Nummer blieb aus, der Grund steht in einem Objekt",
    ergebnis: { ergebnis: "aktiv", stripeFehler: false, aktivierung: { activated: false, provisioned: { ok: false, fehler: { reason: "tenant_cap" } }, profile: PROFIL } },
  },
  {
    fall: "Die Nummer ist bestellt, mit Kennung von Nummer und Auftrag",
    ergebnis: {
      ergebnis: "aktiv",
      stripeFehler: false,
      aktivierung: { activated: true, provisioned: { ok: true, wert: { reason: "queued", numberId: "num_1", jobId: "job_1" } }, profile: PROFIL },
    },
  },
  {
    fall: "Zur Nummer ist nichts vermerkt",
    ergebnis: { ergebnis: "aktiv", stripeFehler: false, aktivierung: { activated: false, profile: PROFIL } },
  },
  {
    fall: "Zur Nummer ist ausdrücklich nichts vermerkt (null)",
    ergebnis: { ergebnis: "aktiv", stripeFehler: false, aktivierung: { activated: false, provisioned: null, profile: PROFIL } },
  },
  {
    fall: "Das Profil des Tarifs ließ sich nicht setzen, der Grund steht dabei",
    ergebnis: {
      ergebnis: "aktiv",
      stripeFehler: false,
      aktivierung: { activated: true, provisioned: { ok: true, wert: { reason: "dry_run", numberId: "num_1" } }, profile: { provisioned: false, reason: "no_plan", keys: 0 } },
    },
  },
  {
    fall: "Das Abo ist beendet, es gab nichts zu aktivieren",
    ergebnis: { ergebnis: "beendet", stripeFehler: false, aktivierung: null },
  },
]) {
  test(`${fall}: Wer den Kunden danach noch einmal abgleicht, bekommt das gespeicherte Ergebnis unverändert`, async () => {
    await stripeAbgleich.erledige(KUNDE, { gelesenAm: GELESEN, ergebnis });

    const gelesen = { ergebnisSeit: await stripeAbgleich.ergebnisSeit(KUNDE, GELESEN), lage: (await stripeAbgleich.lage(KUNDE))?.ergebnis };

    assert.deepEqual(gelesen, { ergebnisSeit: ergebnis, lage: ergebnis });
  });
}

test("Hermes hat zu dem Stripe-Kunden kein Konto gefunden, und Stripe hat ihn nie gemeldet: Er gilt als erledigt, ohne Meldung und ohne Ergebnis", async () => {
  await stripeAbgleich.erledige(KUNDE, { gelesenAm: GELESEN });

  assert.deepEqual(await stripeAbgleich.lage(KUNDE), { gemeldetAm: null, offen: false, ergebnis: null });
});

test("Stripe hat einen Kunden gemeldet, den Hermes noch nie gelesen hat: Er ist offen seit genau dieser Meldung", async () => {
  const gemeldetAm = await stripeAbgleich.melde(KUNDE);

  assert.deepEqual(await stripeAbgleich.lage(KUNDE), { gemeldetAm, offen: true, ergebnis: null });
});

test("Hermes hat den Kunden nach der Meldung gelesen: Er ist nicht mehr offen, und der Zeitpunkt der Meldung bleibt stehen", async () => {
  const gemeldetAm = await stripeAbgleich.melde(KUNDE);
  await stripeAbgleich.erledige(KUNDE, { gelesenAm: await stripeAbgleich.uhr() });

  assert.deepEqual(await stripeAbgleich.lage(KUNDE), { gemeldetAm, offen: false, ergebnis: null });
});

test("Einen Kunden, den Stripe nie gemeldet und Hermes nie gelesen hat, kennt der Abgleich nicht", async () => {
  assert.equal(await stripeAbgleich.lage(KUNDE), null);
});
