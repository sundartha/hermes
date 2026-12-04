import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_marker_1";
const FREMD = "t_marker_gibt_es_nicht";

async function aufbau() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  store.load().tenants.push({ id: MANDANT, status: "active" });
  return { bereiche: speicherBereiche(store), db };
}

test("Marker: ohne Eintrag null, nach dem Markieren die Abo-Kennung, auch in der Datenbank", async () => {
  const { bereiche, db } = await aufbau();
  assert.equal(await bereiche.widerruf.bestaetigtesAbo(MANDANT), null);
  assert.equal(await bereiche.widerruf.bestaetigtesAbo(FREMD), null);
  await bereiche.widerruf.bestaetigungMarkieren(MANDANT, "sub_marker_1");
  assert.equal(await bereiche.widerruf.bestaetigtesAbo(MANDANT), "sub_marker_1");
  const { rows } = await db.query("SELECT widerruf_bestaetigt_abo FROM tenant WHERE id = $1", [MANDANT]);
  assert.equal(rows[0].widerruf_bestaetigt_abo, "sub_marker_1");
});

test("Marker fuer unbekannten Mandanten wirft", async () => {
  const { bereiche } = await aufbau();
  await assert.rejects(() => bereiche.widerruf.bestaetigungMarkieren(FREMD, "sub_x"), /nicht gefunden/);
});
