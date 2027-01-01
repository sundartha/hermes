import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";

const NEUER_KUNDE = "t_abgelehnt";
const ANMELDUNG = {
  tenantId: NEUER_KUNDE,
  idpSubject: "sub-abgelehnt",
  number: { id: "num_abgelehnt", provider: "telnyx", status: "provisioning", country: "DE" },
};

async function meldeAn(hoechstens) {
  const { store, db } = await makePgTestStore();
  await store.init();
  const ergebnis = await speicherBereiche(store).nummernkauf.meldeKundenAn({ ...ANMELDUNG, hoechstens });
  const { rows } = await db.query("SELECT id FROM tenant WHERE id = $1", [NEUER_KUNDE]);
  return { ergebnis, kunden: rows };
}

test("wird die Anmeldung eines neuen Kunden abgelehnt, weil er keine Nummer haben darf, bleibt auch der Kunde nicht zurueck", async () => {
  assert.deepEqual(await meldeAn(0), { ergebnis: { ok: false, fehler: "mandant" }, kunden: [] });
});

test("gelingt die Anmeldung eines neuen Kunden, ist er danach gespeichert", async () => {
  assert.deepEqual(await meldeAn(1), { ergebnis: { ok: true, wert: { job: null } }, kunden: [{ id: NEUER_KUNDE }] });
});
