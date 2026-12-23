import { test } from "node:test";
import assert from "node:assert/strict";
import { registerTenant, makeDefaultState } from "../../src/store/state-ops.js";
import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { kundenkontextAusZustand } from "./kundenkontext-aus-zustand.js";

test("registerTenant komponiert ownerName aus firstName + mehrteiligem lastName", () => {
  const s = makeDefaultState();
  const t = registerTenant(s, "t_a", {
    firstName: "Antonio",
    lastName: "Fotiadis dos Santos Francisco",
  });
  assert.equal(t.firstName, "Antonio");
  assert.equal(t.ownerName, "Antonio Fotiadis dos Santos Francisco");
});

test("Anrede-Vorname kommt aus dem beim Anlegen gesetzten Inhabernamen (eine Quelle)", async () => {
  const s = makeDefaultState();
  registerTenant(s, "t_max", { firstName: "Max", lastName: "Mustermann" });
  const ctx = await kundenkontextAusZustand(s, "t_max");
  assert.equal(ctx.ownerName, "Max Mustermann");
  assert.equal(ctx.firstName, "Max");
});

async function speicherMitKunde(tenantId, identitaet) {
  const { store, db } = await makePgTestStore();
  if (tenantId) await legeMandantAn(store, tenantId);
  const bereiche = speicherBereiche(store);
  if (identitaet) await bereiche.mandantProfil.identitaetSetzen(tenantId, identitaet);
  return { store, db, bereiche };
}

test("T-P2b-G-01: identitaetSetzen setzt den Namen eines bestehenden, namenlosen Kunden in der Kundenzeile", async () => {
  const { store, bereiche } = await speicherMitKunde("t_web");
  await bereiche.mandantProfil.identitaetSetzen("t_web", { firstName: "Web", lastName: "User" });
  const kunde = await store.kunde("t_web");
  assert.equal(kunde.ownerName, "Web User");
  assert.equal(kunde.firstName, "Web");
});

test("T-P2b-G-02: set-if-absent -> vorhandener Name gewinnt", async () => {
  const { store, bereiche } = await speicherMitKunde("t_web", { firstName: "Schon", lastName: "Da" });
  await bereiche.mandantProfil.identitaetSetzen("t_web", { firstName: "Neu", lastName: "Wert" });
  assert.equal((await store.kunde("t_web")).ownerName, "Schon Da", "gesetzter Name wird nicht überschrieben");
});

test("T-P2b-G-03: Existenz-Guard - fehlender Kunde wird NICHT angelegt", async () => {
  const { db, bereiche } = await speicherMitKunde(null);
  await bereiche.mandantProfil.identitaetSetzen("t_ghost", { firstName: "Geist", lastName: "X" });
  const { rows } = await db.query("SELECT id FROM tenant WHERE id = $1", ["t_ghost"]);
  assert.equal(rows.length, 0, "NIE einen Kunden aus dem Nichts erfinden (Invariante 5)");
});

test("T-P2b-G-04: leere Namen -> der Kunde bleibt ohne Namen", async () => {
  const { store, bereiche } = await speicherMitKunde("t_web");
  await bereiche.mandantProfil.identitaetSetzen("t_web", { firstName: "", lastName: "" });
  const kunde = await store.kunde("t_web");
  assert.equal(kunde.ownerName ?? "", "");
});
