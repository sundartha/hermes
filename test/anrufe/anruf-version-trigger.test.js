import assert from "node:assert/strict";
import { test } from "node:test";

import { applySchema } from "../../src/db/migrate.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_anruf_version";
const NUMMER = "+4930555000881";
const GEGENSTELLE = "+4915112349881";

async function mitAnruf() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const call = store.createCall({
    direction: "outbound",
    from: NUMMER,
    to: GEGENSTELLE,
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  await store.persistCall(call.id);
  const version = async () => {
    const { rows } = await db.query("SELECT version::int AS version FROM call WHERE id = $1", [call.id]);
    return rows[0]?.version;
  };
  const anzahl = async () => {
    const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM call");
    return rows[0].anzahl;
  };
  return { store, db, call, version, anzahl };
}

test("Ein neu angelegter Anruf hat Version 0", async () => {
  const { version } = await mitAnruf();
  assert.equal(await version(), 0);
});

test("Erneutes Schreiben der Anrufzeile durch den Gesamt-Flush zaehlt die Version um genau 1 hoch", async () => {
  const { store, call, version } = await mitAnruf();
  call.goal = "Anderes Ziel";
  await store.persistCall(call.id);
  assert.equal(await version(), 1);
});

test("Ein Einzel-Schreiber (Stille-Zaehler) zaehlt die Version um genau 1 hoch", async () => {
  const { store, call, version } = await mitAnruf();
  await store.countNoSpeechTurn(call.id);
  assert.equal(await version(), 1);
  await store.countNoSpeechTurn(call.id);
  assert.equal(await version(), 2);
});

test("Das Gespraechsende zaehlt die Version um genau 1 hoch", async () => {
  const { store, call, version } = await mitAnruf();
  await store.endCallRecord(call.id);
  assert.equal(await version(), 1);
});

test("Ein Schreiben ohne passende Zeile legt keine Anrufzeile an", async () => {
  const { store, anzahl } = await mitAnruf();
  const vorher = await anzahl();
  const stand = await store.countNoSpeechTurn("call_gibt_es_nicht");
  assert.equal(stand, 0);
  assert.equal(await anzahl(), vorher);
});

test("Die Migration auf einer Tabelle ohne Versionsspalte setzt bestehende Zeilen auf 0 und zaehlt danach hoch", async () => {
  const { store, db, call, version } = await mitAnruf();
  await db.exec("DROP TRIGGER call_version_hochzaehlen ON call; ALTER TABLE call DROP COLUMN version");
  await applySchema(db);
  assert.equal(await version(), 0);
  await store.countNoSpeechTurn(call.id);
  assert.equal(await version(), 1);
});

test("Die Migration zweimal auszufuehren wirft nicht und aendert die Version nicht", async () => {
  const { store, db, call, version } = await mitAnruf();
  await store.countNoSpeechTurn(call.id);
  await applySchema(db);
  await applySchema(db);
  assert.equal(await version(), 1);
  await store.countNoSpeechTurn(call.id);
  assert.equal(await version(), 2);
});
