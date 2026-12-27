import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";

const { store, db } = await makePgTestStore();
const { mandantProfil } = speicherBereiche(store);

async function legeAn(id, { name = "", land = null } = {}) {
  await db.query(`INSERT INTO tenant (id, status, owner_name, country) VALUES ($1, 'active', $2, $3)`, [id, name, land]);
}

async function nameVon(id) {
  const { rows } = await db.query(`SELECT owner_name, first_name FROM tenant WHERE id = $1`, [id]);
  return rows[0];
}

test("tenantGeo liefert das Land des Mandanten, ohne Mandanten null", async () => {
  await legeAn("t_land", { land: "FR" });

  assert.deepEqual(await mandantProfil.tenantGeo("t_land"), { country: "FR" });
  assert.deepEqual(await mandantProfil.tenantGeo("t_unbekannt"), { country: null });
});

test("Meldet sich ein Mandant ohne Namen an, steht sein Name danach in der Kundenzeile", async () => {
  await legeAn("t_ohne_namen");

  await mandantProfil.identitaetSetzen("t_ohne_namen", { firstName: "Ada", lastName: "Lovelace" });

  assert.deepEqual(await nameVon("t_ohne_namen"), { owner_name: "Ada Lovelace", first_name: "Ada" });
});

test("Ein vorhandener Name bleibt bei einer späteren Anmeldung mit anderem Namen stehen", async () => {
  await legeAn("t_mit_namen", { name: "Vorhanden Schon" });

  await mandantProfil.identitaetSetzen("t_mit_namen", { firstName: "Neu", lastName: "Name" });

  assert.equal((await nameVon("t_mit_namen")).owner_name, "Vorhanden Schon");
});
