import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const { store, db } = await makePgTestStore();
await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ('B', 'active', 'sub-b'), ('C', 'active', 'sub-c')`);
await db.query(
  `INSERT INTO account (sub, tenant_id, email) VALUES ('sub-merged', 'B', 'gemergt@x.test'), ('sub-c', 'B', 'c@x.test')`,
);

for (const [fall, sub, erwartet] of [
  ["ohne Anmeldung (null)", null, null],
  ["leere Anmeldung", "", null],
  ["ohne Anmeldung (undefined)", undefined, null],
  ["unbekannte Anmeldung", "sub-unbekannt", null],
  ["Anmeldung nur als idp_subject des Kunden", "sub-b", "B"],
  ["zusaetzliche Anmeldung, per E-Mail einem Kunden zugeordnet", "sub-merged", "B"],
  ["Zuordnung der Anmeldung hat Vorrang vor idp_subject", "sub-c", "B"],
]) {
  test(`mandantZuAnmeldung liest aus der Datenbank: ${fall} -> ${erwartet}, nie der Betreiber`, async () => {
    assert.equal(await mandantZuAnmeldungIn(store)(sub), erwartet);
  });
}
