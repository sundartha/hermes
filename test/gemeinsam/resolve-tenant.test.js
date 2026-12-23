import { test, before } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import {
  tenantsOf,
  findTenant,
  createCall,
} from "../../src/store/state-ops.js";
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

test("tenantsOf: Zustand ohne tenants liefert leere Liste, findTenant ohne id findet nichts", () => {
  const zustandOhneMandanten = seedState({});
  assert.deepEqual(tenantsOf(zustandOhneMandanten), []);
  assert.equal(findTenant(zustandOhneMandanten, undefined), null);
});

test("[NIE1] createCall vergibt call_ + Zeitstempel(36) + Zufallsstellen 2 bis 5 (36)", (t) => {
  const FESTER_ZUFALL = 0.123456789;
  const FESTE_UHRZEIT_MS = 1_700_000_000_000;
  t.mock.method(Math, "random", () => FESTER_ZUFALL);
  t.mock.method(Date, "now", () => FESTE_UHRZEIT_MS);
  const zustand = seedState({});
  const call = createCall(zustand, {
    direction: "outbound",
    from: "+4930123456",
    to: "+4930654321",
    tenantId: TENANT_B,
  });
  assert.equal(
    call.id,
    "call_" + FESTE_UHRZEIT_MS.toString(36) + FESTER_ZUFALL.toString(36).slice(2, 6),
  );
});

test("Fassade pg.js (pglite) exportiert mandantZuAnmeldung", async () => {
  const { store } = await makePgTestStore();
  assert.equal(
    typeof store.mandantZuAnmeldung,
    "function",
    "pg.mandantZuAnmeldung fehlt (Re-Export-Landmine)",
  );
});
