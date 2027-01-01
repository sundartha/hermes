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

const kaufVonB = (id) => ({ id, tenantId: "t_b", status: "provisioning", country: "US" });
const laufenderKaufVonB = (id) => ({ ...kaufVonB(id), kaufLauf: "lauf_von_b", kaufAnspruchBis: "2026-12-24T08:04:40.000Z" });
const auftragVonB = (numberId) => ({ id: `job_${numberId}`, tenantId: "t_b", numberId, createdAt: "2026-12-24T08:00:00.000Z", instanz: "server_alt" });

const { store, db } = await speicherMitNummern({
  numbers: [
    { id: "num_von_a", tenantId: "t_a", status: "active", e164: "+14155550180" },
    nummerVonB("num_freigabe", "+14155550181"),
    nummerVonB("num_beleg_neu", "+14155550182"),
    nummerVonB("num_beleg_weg", "+14155550183"),
    nummerVonB("num_registrierung", "+14155550184"),
    nummerVonB("num_tausch", "+14155550185"),
    kaufVonB("num_kauf_frei"),
    laufenderKaufVonB("num_freigeben"),
    laufenderKaufVonB("num_preis"),
    laufenderKaufVonB("num_aktivieren"),
    laufenderKaufVonB("num_scheitern"),
    kaufVonB("num_ohne_auftrag"),
    kaufVonB("num_abschliessen"),
    kaufVonB("num_uebernehmen"),
    kaufVonB("num_lesen"),
  ],
  provisioningJobs: [auftragVonB("num_abschliessen"), auftragVonB("num_uebernehmen"), auftragVonB("num_lesen")],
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
  { fall: "ihren Kauf zu beanspruchen", schreibe: () => store.kaufBeanspruchen({ tenantId: "t_a", numberId: "num_kauf_frei", lauf: "lauf_von_a" }) },
  { fall: "ihren laufenden Kauf freizugeben", schreibe: () => store.kaufFreigeben({ tenantId: "t_a", numberId: "num_freigeben", lauf: "lauf_von_b" }) },
  {
    fall: "ihr einen Preis einzutragen",
    schreibe: () => store.preisMerken({ tenantId: "t_a", numberId: "num_preis", lauf: "lauf_von_b", cents: 900, land: "DE" }),
  },
  {
    fall: "ihr eine Rufnummer zu geben",
    schreibe: () => store.nummerAktivieren({ tenantId: "t_a", numberId: "num_aktivieren", e164: "+14155550186", providerNumberId: "tel_von_a" }),
  },
  {
    fall: "ihren Kauf scheitern zu lassen",
    schreibe: () => store.nummerScheitern({ tenantId: "t_a", numberId: "num_scheitern", lauf: "lauf_von_b", aufgegebenAm: "2026-12-24T08:01:00.000Z" }),
  },
  {
    fall: "einen Kaufauftrag für sie anzulegen",
    schreibe: () =>
      store.legeAuftragAn({ tenantId: "t_a", numberId: "num_ohne_auftrag", idempotencyKey: "provision_num_ohne_auftrag", jetztIso: "2026-12-24T08:01:00.000Z" }),
  },
  {
    fall: "ihren Kaufauftrag abzuschließen",
    schreibe: () => store.auftragMarkieren({ tenantId: "t_a", jobId: "job_num_abschliessen", status: "done" }),
  },
  {
    fall: "ihren Kaufauftrag zu übernehmen",
    schreibe: () => store.uebernimmAuftrag({ tenantId: "t_a", jobId: "job_num_uebernehmen", alt: "server_alt", neu: "server_von_a" }),
  },
]) {
  test(`Nennt Kunde A die Nummer von Kunde B, um ${fall}, ändert sich keine Nummer und es entsteht kein Auftrag`, async () => {
    const vorher = await gespeichert();
    await schreibe().catch(() => {});
    assert.deepEqual(await gespeichert(), vorher);
  });
}

test("Fragt Kunde A nach dem Kaufstand der Nummer von Kunde B, erfährt er weder Nummer noch Auftrag", async () => {
  assert.deepEqual(await store.kaufstand({ tenantId: "t_a", numberId: "num_lesen", idempotencyKey: "provision_num_lesen" }), {
    number: null,
    job: null,
  });
});
