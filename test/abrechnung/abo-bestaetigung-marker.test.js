import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";

import { seedState, tempDataDir } from "../helpers.js";

const MANDANT = "t_marker_1";
const FREMD = "t_marker_gibt_es_nicht";

let bereiche;

before(async () => {
  process.env.DATA_DIR = tempDataDir(seedState({ tenants: [{ id: MANDANT, status: "active" }] }));
  const store = await import("../../src/store.js");
  await store.oeffneSpeicher();
  bereiche = store.speicherBereiche(store);
});

test("Marker: ohne Eintrag null, nach dem Markieren die Abo-Kennung, auch auf der Platte", async () => {
  assert.equal(await bereiche.widerruf.bestaetigtesAbo(MANDANT), null);
  assert.equal(await bereiche.widerruf.bestaetigtesAbo(FREMD), null);
  await bereiche.widerruf.bestaetigungMarkieren(MANDANT, "sub_marker_1");
  assert.equal(await bereiche.widerruf.bestaetigtesAbo(MANDANT), "sub_marker_1");
  const datei = path.join(process.env.DATA_DIR, "store.json");
  const gespeichert = JSON.parse(fs.readFileSync(datei, "utf8")).tenants.find((t) => t.id === MANDANT);
  assert.equal(gespeichert.widerrufBestaetigtAbo, "sub_marker_1");
});

test("Marker fuer unbekannten Mandanten wirft", async () => {
  await assert.rejects(() => bereiche.widerruf.bestaetigungMarkieren(FREMD, "sub_x"), /nicht gefunden/);
});
