import { test, before } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const TENANT_B = "B";
const SUB_B = "sub-b";
const UNKNOWN_SUB = "sub-unbekannt";
const MERGED_SUB = "sub-merged";

let makePgTestStore;
before(async () => {
  ({ makePgTestStore } = await import("../pg-helpers.js"));
});

const SUB_C = "sub-c";
const TENANT_C = "C";

async function speicherMitAnmeldungen() {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2), ($3, 'active', $4)`, [TENANT_B, SUB_B, TENANT_C, SUB_C]);
  await db.query(`INSERT INTO account (sub, tenant_id, email) VALUES ($1, $2, 'gemergt@x.test'), ($3, $2, 'c@x.test')`, [MERGED_SUB, TENANT_B, SUB_C]);
  return store;
}

const ANMELDUNG_ZU_KUNDE = [
  ["ohne Anmeldung (null)", null, null],
  ["leere Anmeldung", "", null],
  ["ohne Anmeldung (undefined)", undefined, null],
  ["unbekannte Anmeldung", UNKNOWN_SUB, null],
  ["Anmeldung nur als idp_subject des Kunden", SUB_B, TENANT_B],
  ["zusaetzliche Anmeldung, per E-Mail einem Kunden zugeordnet", MERGED_SUB, TENANT_B],
  ["Zuordnung der Anmeldung hat Vorrang vor idp_subject", SUB_C, TENANT_B],
];

for (const [fall, sub, erwartet] of ANMELDUNG_ZU_KUNDE) {
  test(`mandantZuAnmeldung liest aus der Datenbank: ${fall} -> ${erwartet}, nie der Betreiber`, async () => {
    const store = await speicherMitAnmeldungen();
    const kunde = await store.mandantZuAnmeldung(sub);
    assert.equal(kunde, erwartet);
    assert.notEqual(kunde, BOOTSTRAP_TENANT_ID);
  });
}
