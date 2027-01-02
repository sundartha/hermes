import assert from "node:assert/strict";
import { test } from "node:test";

import { createPgPoolRunner } from "../../src/store/eingang.ts";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { bisEineAnfrageBlockiertIst } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { merkeTrennungenNeuerPools } from "../helpers/pool-getrennt.js";
import { befuellteDatenbank } from "../last/bestand-welt.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const KUNDE = "cus_abgleich";
const STARTER = Object.freeze({
  ergebnis: "aktiv",
  stripeFehler: false,
  aktivierung: { activated: false, provisioned: { ok: false, fehler: "tenant_cap" }, profile: { provisioned: true, reason: null, keys: 3 } },
});
const PRO = Object.freeze({ ...STARTER, aktivierung: null });

const EINE_MIKROSEKUNDE_FRUEHER = "2026-12-29 18:00:00.000001+00";
const GELESEN = "2026-12-29 18:00:00.000002+00";
const EINE_MIKROSEKUNDE_SPAETER = "2026-12-29 18:00:00.000003+00";

for (const { fall, seit, gilt } of [
  { fall: "eine Mikrosekunde vor dem Lesen", seit: EINE_MIKROSEKUNDE_FRUEHER, gilt: STARTER },
  { fall: "genau beim Lesen", seit: GELESEN, gilt: STARTER },
  { fall: "eine Mikrosekunde nach dem Lesen", seit: EINE_MIKROSEKUNDE_SPAETER, gilt: null },
]) {
  test(`Stripe meldet eine Änderung ${fall}: Das gelesene Ergebnis ${gilt ? "gilt vollständig für diese Meldung" : "gilt für diese Meldung nicht"}`, async () => {
    const { stripeAbgleich } = (await makePgTestStore()).store;
    await stripeAbgleich.erledige(KUNDE, { gelesenAm: GELESEN, ergebnis: STARTER });

    assert.deepEqual(await stripeAbgleich.ergebnisSeit(KUNDE, seit), gilt);
  });
}

test("Ein langsamer Server trägt sein älteres Lesen erst nach dem neueren eines anderen ein: Das neuere Ergebnis bleibt", async () => {
  const { stripeAbgleich } = (await makePgTestStore()).store;
  await stripeAbgleich.erledige(KUNDE, { gelesenAm: GELESEN, ergebnis: PRO });

  await stripeAbgleich.erledige(KUNDE, { gelesenAm: EINE_MIKROSEKUNDE_FRUEHER, ergebnis: STARTER });

  assert.deepEqual(await stripeAbgleich.ergebnisSeit(KUNDE, GELESEN), PRO);
});

test("Hermes findet beim neueren Lesen kein Konto zu dem Kunden: Das ältere Ergebnis gilt nicht für den neueren Zeitpunkt", async () => {
  const { stripeAbgleich } = (await makePgTestStore()).store;
  await stripeAbgleich.erledige(KUNDE, { gelesenAm: EINE_MIKROSEKUNDE_FRUEHER, ergebnis: STARTER });

  await stripeAbgleich.erledige(KUNDE, { gelesenAm: GELESEN });

  assert.equal(await stripeAbgleich.ergebnisSeit(KUNDE, EINE_MIKROSEKUNDE_FRUEHER), null);
});

test("Zwei Meldungen für denselben Kunden treffen gleichzeitig ein, und Hermes liest zwischen ihren Zeitpunkten: Der Kunde bleibt offen, und das Gelesene gilt für keine der beiden", { timeout: 60_000 }, async (t) => {
  const datenbank = await befuellteDatenbank(t, []);
  if (!datenbank) return;
  const allesGetrennt = merkeTrennungenNeuerPools(t);
  const { runner, close } = await createPgPoolRunner(datenbank.adresse);
  try {
    const { stripeAbgleich } = makePgStore(runner);
    await stripeAbgleich.melde(KUNDE);

    const ersteMeldung = await mitVerbindung(datenbank.adresse, async (zweiteMeldung) => {
      await zweiteMeldung.query("BEGIN");
      await zweiteMeldung.query("SELECT 1 FROM stripe_kunde_abgleich WHERE kunde = $1 FOR UPDATE", [KUNDE]);
      const wartet = stripeAbgleich.melde(KUNDE);
      assert.ok(await bisEineAnfrageBlockiertIst({ verwaltung: datenbank.adresse }, wartet), "die erste Meldung wartet auf die zweite");
      const gelesenAm = await stripeAbgleich.uhr();
      await zweiteMeldung.query("UPDATE stripe_kunde_abgleich SET gemeldet_am = clock_timestamp() WHERE kunde = $1", [KUNDE]);
      await zweiteMeldung.query("COMMIT");
      const gemeldetAm = await wartet;
      await stripeAbgleich.erledige(KUNDE, { gelesenAm, ergebnis: STARTER });
      return gemeldetAm;
    });

    const { rows } = await runner.withClient((client) => client.query("SELECT gelesen_am < gemeldet_am AS offen FROM stripe_kunde_abgleich WHERE kunde = $1", [KUNDE]));
    assert.deepEqual({ offen: rows[0].offen, gilt: await stripeAbgleich.ergebnisSeit(KUNDE, ersteMeldung) }, { offen: true, gilt: null });
  } finally {
    await close();
    await allesGetrennt();
  }
});
