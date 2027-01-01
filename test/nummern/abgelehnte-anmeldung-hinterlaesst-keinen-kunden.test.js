import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore, nummernIn } from "../pg-helpers.js";

const NEUER_KUNDE = "t_abgelehnt";
const ANMELDUNG = { tenantId: NEUER_KUNDE, idpSubject: "sub-abgelehnt", country: "DE" };

async function meldeAn(hoechstens) {
  const { store, db } = await makePgTestStore();
  await store.init();
  const ergebnis = await store.meldeKundenAn({ ...ANMELDUNG, hoechstens });
  const { rows } = await db.query("SELECT id FROM tenant WHERE id = $1", [NEUER_KUNDE]);
  return { ergebnis, kunden: rows, nummern: await nummernIn(db) };
}

test("wird die Anmeldung eines neuen Kunden abgelehnt, weil er keine Nummer haben darf, bleibt auch der Kunde nicht zurueck", async () => {
  assert.deepEqual(await meldeAn(0), { ergebnis: { ok: false, fehler: "mandant" }, kunden: [], nummern: [] });
});

test("gelingt die Anmeldung eines neuen Kunden, sind er und genau die zugesagte Nummer danach gespeichert", async () => {
  const { ergebnis, kunden, nummern } = await meldeAn(1);
  assert.equal(ergebnis.ok, true);
  const { id, tenantId, provider, country, status, e164 } = ergebnis.wert.number;
  assert.deepEqual({ tenantId, provider, country, status, e164 }, { tenantId: NEUER_KUNDE, provider: "telnyx", country: "DE", status: "provisioning", e164: null });
  assert.deepEqual(kunden, [{ id: NEUER_KUNDE }]);
  assert.deepEqual(nummern, [{ id, status: "provisioning", e164: null }]);
});
