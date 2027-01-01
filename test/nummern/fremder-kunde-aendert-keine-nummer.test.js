import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherMitNummern } from "../pg-helpers.js";

const nummerVonB = (id, e164) => ({
  id,
  tenantId: "t_b",
  status: "active",
  e164,
  provider: "telnyx",
  country: "US",
  providerNumberId: `tel_${id}`,
  elInboundTrunkBelegtAt: "2026-12-01T08:00:00.000Z",
  elInboundTrunkZugangFp: "fp_von_b",
});

const { store, db } = await speicherMitNummern({
  numbers: [
    { id: "num_von_a", tenantId: "t_a", status: "active", e164: "+14155550180" },
    nummerVonB("num_freigabe", "+14155550181"),
    nummerVonB("num_beleg_neu", "+14155550182"),
    nummerVonB("num_beleg_weg", "+14155550183"),
    nummerVonB("num_registrierung", "+14155550184"),
    nummerVonB("num_tausch", "+14155550185"),
  ],
});

const gespeichert = async () => ({
  nummern: (await db.query("SELECT * FROM number ORDER BY id")).rows,
  auftraege: (await db.query("SELECT * FROM provisioning_job ORDER BY id")).rows,
});

for (const { fall, schreibe } of [
  { fall: "sie freizugeben", schreibe: () => store.nummerFreigeben({ id: "num_freigabe", tenantId: "t_a", e164: "+14155550181" }) },
  {
    fall: "ihr einen neuen Leitungsbeleg zu geben",
    schreibe: () => store.trunkBelegSetzen({ tenantId: "t_a", numberId: "num_beleg_neu", nowIso: "2026-12-24T08:00:00.000Z", zugangFp: "fp_von_a" }),
  },
  { fall: "ihren Leitungsbeleg zu entfernen", schreibe: () => store.trunkBelegLoeschen({ tenantId: "t_a", numberId: "num_beleg_weg" }) },
  {
    fall: "ihr eine Registrierung einzutragen",
    schreibe: () => store.registrierungEintragen({ tenantId: "t_a", numberId: "num_registrierung", phoneNumberId: "phnum_von_a" }),
  },
  { fall: "sie zu tauschen", schreibe: () => store.ersatzAnfordern({ tenantId: "t_a", oldNumberId: "num_tausch", lauf: "lauf_von_a" }) },
]) {
  test(`Nennt Kunde A die Nummer von Kunde B, um ${fall}, ändert sich keine Nummer und es entsteht kein Auftrag`, async () => {
    const vorher = await gespeichert();
    await schreibe().catch(() => {});
    assert.deepEqual(await gespeichert(), vorher);
  });
}
