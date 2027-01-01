import { test } from "node:test";
import assert from "node:assert/strict";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

async function speicherMitKunde(tenantId, identitaet) {
  const { store, db } = await makePgTestStore();
  if (tenantId) await legeMandantAn(store, tenantId);
  if (identitaet) await store.identitaetSetzenFallsLeer(tenantId, identitaet);
  return { store, db };
}

test("T-P2b-G-01: identitaetSetzenFallsLeer setzt den Namen eines bestehenden, namenlosen Kunden in der Kundenzeile", async () => {
  const { store } = await speicherMitKunde("t_web");
  await store.identitaetSetzenFallsLeer("t_web", { firstName: "Web", lastName: "User" });
  const kunde = await store.kunde("t_web");
  assert.equal(kunde.ownerName, "Web User");
  assert.equal(kunde.firstName, "Web");
});

test("T-P2b-G-02: set-if-absent -> vorhandener Name gewinnt", async () => {
  const { store } = await speicherMitKunde("t_web", { firstName: "Schon", lastName: "Da" });
  await store.identitaetSetzenFallsLeer("t_web", { firstName: "Neu", lastName: "Wert" });
  assert.equal((await store.kunde("t_web")).ownerName, "Schon Da", "gesetzter Name wird nicht überschrieben");
});

test("T-P2b-G-03: Existenz-Guard - fehlender Kunde wird NICHT angelegt", async () => {
  const { store, db } = await speicherMitKunde(null);
  await store.identitaetSetzenFallsLeer("t_ghost", { firstName: "Geist", lastName: "X" });
  const { rows } = await db.query("SELECT id FROM tenant WHERE id = $1", ["t_ghost"]);
  assert.equal(rows.length, 0, "NIE einen Kunden aus dem Nichts erfinden (Invariante 5)");
});

test("T-P2b-G-04: leere Namen -> der Kunde bleibt ohne Namen", async () => {
  const { store } = await speicherMitKunde("t_web");
  await store.identitaetSetzenFallsLeer("t_web", { firstName: "", lastName: "" });
  const kunde = await store.kunde("t_web");
  assert.equal(kunde.ownerName ?? "", "");
});
