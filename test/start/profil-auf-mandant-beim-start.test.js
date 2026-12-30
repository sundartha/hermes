import assert from "node:assert/strict";
import { test } from "node:test";

import { schemaMitStartdatenAnlegen } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const starten = schemaMitStartdatenAnlegen;
const profileIn = async (db) => (await db.query("SELECT tenant_id, data FROM profile ORDER BY tenant_id")).rows.map((zeile) => ({ ...zeile }));

test("Beim Start zieht ein Profil von der E-Mail auf den Mandanten des Kontos um, ein Profil ohne Konto bleibt, ein weiterer Start ändert nichts", async () => {
  const db = await neueTestdatenbank();
  await starten(db);
  await db.query("INSERT INTO tenant (id, status) VALUES ('t_x', 'active')");
  await db.query("INSERT INTO account (sub, email, tenant_id) VALUES ('sub-x', 'x@mail', 't_x')");
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ('x@mail', '{"unrestricted":true}'), ('orphan@mail', '{"maxCallsPerHour":3}')`);
  const umgezogen = [
    { tenant_id: "orphan@mail", data: { maxCallsPerHour: 3 } },
    { tenant_id: "t_x", data: { unrestricted: true } },
  ];

  await starten(db);
  assert.deepEqual(await profileIn(db), umgezogen, "nach dem Start liegt das Profil unter t_x, das ohne Konto unverändert daneben");

  await starten(db);
  assert.deepEqual(await profileIn(db), umgezogen, "ein weiterer Start lässt die Profile, wie sie sind");
});
