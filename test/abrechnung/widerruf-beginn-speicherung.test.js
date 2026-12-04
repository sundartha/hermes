import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const FREMD = "t_widerruf_gibt_es_nicht";
const JETZT_MS = Date.parse("2026-12-01T10:00:00.000Z");
const JETZT_ISO = "2026-12-01T10:00:00.000Z";
const VERSION = "widerruf-beginn-v1";
const MS_PER_DAY = 86_400_000;

function vorMs(ms) {
  return new Date(JETZT_MS - ms).toISOString();
}

const TABELLE = [
  { id: "t_wb_1ms", name: "eine Millisekunde alt: wiederverwendet", at: vorMs(1), version: VERSION, neu: false },
  { id: "t_wb_gleich", name: "gleicher Zeitpunkt (0 ms alt): wiederverwendet", at: vorMs(0), version: VERSION, neu: false },
  { id: "t_wb_knapp", name: "knapp unter 24 h: wiederverwendet", at: vorMs(MS_PER_DAY - 1), version: VERSION, neu: false },
  { id: "t_wb_genau", name: "genau 24 h: neu", at: vorMs(MS_PER_DAY), version: VERSION, neu: true },
  { id: "t_wb_25h", name: "25 h: neu", at: vorMs(MS_PER_DAY + 3_600_000), version: VERSION, neu: true },
  { id: "t_wb_v0", name: "andere Version: neu", at: vorMs(1000), version: "widerruf-beginn-v0", neu: true },
  { id: "t_wb_zukunft", name: "Zeitpunkt in der Zukunft: neu", at: vorMs(-1000), version: VERSION, neu: true },
  { id: "t_wb_unlesbar", name: "Zeitpunkt unlesbar: neu", at: "kein-datum", version: VERSION, neu: true },
];
const OHNE = "t_wb_ohne";
const UNBERUEHRT = "t_wb_unberuehrt";
const PLATTE = "t_wb_platte";

const MANDANTEN = [
  ...TABELLE.map((z) => ({ id: z.id, widerrufBeginnAt: z.at, widerrufBeginnVersion: z.version })),
  { id: OHNE },
  { id: UNBERUEHRT },
  { id: PLATTE },
];
const BEGINN_SQL = "SELECT widerruf_beginn_at, widerruf_beginn_version FROM tenant WHERE id = $1";
const ZAEHLER_EINRICHTEN = `
  CREATE TABLE schreibzaehler (n int NOT NULL);
  INSERT INTO schreibzaehler VALUES (0);
  CREATE FUNCTION schreibzaehler_fn() RETURNS trigger AS $$
  BEGIN UPDATE schreibzaehler SET n = n + 1; RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER schreibzaehler_tr BEFORE UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION schreibzaehler_fn();`;
const ZAEHLER_SQL = "SELECT n FROM schreibzaehler";

async function aufbau() {
  const { store, db } = await makePgTestStore();
  for (const mandant of MANDANTEN) {
    await legeMandantAn(store, mandant.id);
    await db.query("UPDATE tenant SET widerruf_beginn_at = $2, widerruf_beginn_version = $3 WHERE id = $1", [
      mandant.id,
      mandant.widerrufBeginnAt ?? null,
      mandant.widerrufBeginnVersion ?? null,
    ]);
    store.load().tenants.push({ status: "active", ...mandant });
  }
  await db.exec(ZAEHLER_EINRICHTEN);
  return { bereiche: speicherBereiche(store), db };
}

const EINGABE = { nowMs: JETZT_MS, version: VERSION };

test("ohne Vorgaenger: Zeitpunkt kommt aus der uebergebenen Uhr, wird mit Version am Mandanten gespeichert", async () => {
  const { bereiche } = await aufbau();
  assert.equal(await bereiche.widerruf.tenantWiderrufBeginn(OHNE), null);
  const ergebnis = await bereiche.widerruf.erfassen(OHNE, EINGABE);
  assert.deepEqual(ergebnis, { beginn: { at: JETZT_ISO, version: VERSION }, neu: true });
  assert.deepEqual(await bereiche.widerruf.tenantWiderrufBeginn(OHNE), { at: JETZT_ISO, version: VERSION });
  assert.equal(await bereiche.widerruf.tenantWiderrufBeginn(UNBERUEHRT), null, "andere Mandanten bleiben leer");
});

for (const fall of TABELLE) {
  test(`Wiederverwendung: ${fall.name}`, async () => {
    const { bereiche } = await aufbau();
    const ergebnis = await bereiche.widerruf.erfassen(fall.id, EINGABE);
    const erwartet = fall.neu ? { at: JETZT_ISO, version: VERSION } : { at: fall.at, version: fall.version };
    assert.deepEqual(ergebnis, { beginn: erwartet, neu: fall.neu });
    assert.deepEqual(await bereiche.widerruf.tenantWiderrufBeginn(fall.id), erwartet, "Speicher haelt den Rueckgabewert");
  });
}

test("unbekannter Mandant: Erfassen wirft, nichts wird ohne Nachweis angenommen", async () => {
  const { bereiche } = await aufbau();
  await assert.rejects(bereiche.widerruf.erfassen(FREMD, EINGABE), /nicht gefunden/);
  assert.equal(await bereiche.widerruf.tenantWiderrufBeginn(FREMD), null);
});

test("neu erfasster Zeitpunkt steht mit Version in der Datenbank, Wiederverwendung schreibt nichts", async () => {
  const { bereiche, db } = await aufbau();
  const schreibvorgaenge = async () => {
    const { rows } = await db.query(ZAEHLER_SQL);
    return rows[0].n;
  };
  await bereiche.widerruf.erfassen("t_wb_1ms", EINGABE);
  assert.equal(await schreibvorgaenge(), 0);
  await bereiche.widerruf.erfassen(PLATTE, EINGABE);
  assert.equal(await schreibvorgaenge(), 1);
  const { rows } = await db.query(BEGINN_SQL, [PLATTE]);
  assert.equal(rows[0].widerruf_beginn_at, JETZT_ISO);
  assert.equal(rows[0].widerruf_beginn_version, VERSION);
});
