import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultSettings, speicherBereiche } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";

async function aufbau() {
  const { store, db } = await makePgTestStore();
  return { db, bereiche: speicherBereiche(store) };
}

test("kunde: das gespeicherte Profil des Mandanten kommt aus Postgres zurueck, ohne Profilzeile ist es null", async () => {
  const { db, bereiche } = await aufbau();
  await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ('t_p', 'active', 'Ada'), ('t_ohne', 'active', 'Bea')`);
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, ["t_p", JSON.stringify({ maxCallsPerHour: 3 })]);

  assert.deepEqual((await bereiche.mandant.kunde("t_p")).profile, { maxCallsPerHour: 3 });
  assert.equal((await bereiche.mandant.kunde("t_ohne")).profile, null);
});

const VORNAMEN = [
  { ownerName: "Ada Lovelace", firstName: null, erwartet: "Ada" },
  { ownerName: "Ada Lovelace", firstName: "", erwartet: "Ada" },
  { ownerName: "  Grace  Brewster Hopper ", firstName: "", erwartet: "Grace" },
  { ownerName: "  Grace  Brewster Hopper ", firstName: "Gracie", erwartet: "Gracie" },
  { ownerName: "  \tAnna Berg", firstName: null, erwartet: "Anna" },
  { ownerName: "Mara", firstName: null, erwartet: "Mara" },
  { ownerName: "   ", firstName: null, erwartet: "" },
  { ownerName: null, firstName: null, erwartet: "" },
  { kennung: "FMT-23 ", ownerName: "田中太郎", firstName: null, erwartet: "田中太郎" },
  { kennung: "FMT-23 ", ownerName: "田中 太郎", firstName: null, erwartet: "田中" },
];

for (const [nr, { kennung = "", ownerName, firstName, erwartet }] of VORNAMEN.entries()) {
  test(`${kennung}kunde: Anrede-Vorname fuer owner_name ${JSON.stringify(ownerName)} und first_name ${JSON.stringify(firstName)} ist ${JSON.stringify(erwartet)}`, async () => {
    const { db, bereiche } = await aufbau();
    const id = `t_v${nr}`;
    await db.query(`INSERT INTO tenant (id, status, owner_name, first_name) VALUES ($1, 'active', $2, $3)`, [
      id,
      ownerName,
      firstName,
    ]);

    assert.equal((await bereiche.mandant.tenantContext(id)).firstName, erwartet);
  });
}

test("kunde: ein Mandant ohne Zeile in Postgres liefert leere Stammdaten und Standard-Einstellungen statt eines Fehlers", async () => {
  const { bereiche } = await aufbau();

  const kunde = await bereiche.mandant.kunde("t_gibt_es_nicht");
  assert.equal(kunde.ownerName, null);
  assert.equal(kunde.country, null);
  assert.equal(kunde.privateNumber, null);
  assert.equal(kunde.profile, null);
  assert.deepEqual(kunde.settings, defaultSettings());
  assert.deepEqual(await bereiche.mandantProfil.tenantGeo("t_gibt_es_nicht"), { country: null });
});
