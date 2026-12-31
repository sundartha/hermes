import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgTestStore } from "../pg-helpers.js";

const { store, db } = await makePgTestStore();
const { mandantProfil } = speicherBereiche(store);

test("tenantGeo liefert das Land des Mandanten, ohne Mandanten null", async () => {
  await db.query("INSERT INTO tenant (id, status, country) VALUES ('t_land', 'active', 'FR')");

  assert.deepEqual(await mandantProfil.tenantGeo("t_land"), { country: "FR" });
  assert.deepEqual(await mandantProfil.tenantGeo("t_unbekannt"), { country: null });
});
