import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, test } from "node:test";

import { seedState, tempDataDir } from "../helpers.js";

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

let bereiche;

before(async () => {
  process.env.DATA_DIR = tempDataDir(
    seedState({
      tenants: [
        ...TABELLE.map((z) => ({
          id: z.id,
          status: "active",
          widerrufBeginnAt: z.at,
          widerrufBeginnVersion: z.version,
        })),
        { id: OHNE, status: "active" },
        { id: UNBERUEHRT, status: "active" },
        { id: PLATTE, status: "active" },
      ],
    }),
  );
  const store = await import("../../src/store.js");
  await store.oeffneSpeicher();
  bereiche = store.speicherBereiche(store);
});

const EINGABE = { nowMs: JETZT_MS, version: VERSION };

test("ohne Vorgaenger: Zeitpunkt kommt aus der uebergebenen Uhr, wird mit Version am Mandanten gespeichert", async () => {
  assert.equal(await bereiche.widerruf.tenantWiderrufBeginn(OHNE), null);
  const ergebnis = await bereiche.widerruf.erfassen(OHNE, EINGABE);
  assert.deepEqual(ergebnis, { beginn: { at: JETZT_ISO, version: VERSION }, neu: true });
  assert.deepEqual(await bereiche.widerruf.tenantWiderrufBeginn(OHNE), { at: JETZT_ISO, version: VERSION });
  assert.equal(await bereiche.widerruf.tenantWiderrufBeginn(UNBERUEHRT), null, "andere Mandanten bleiben leer");
});

for (const fall of TABELLE) {
  test(`Wiederverwendung: ${fall.name}`, async () => {
    const ergebnis = await bereiche.widerruf.erfassen(fall.id, EINGABE);
    const erwartet = fall.neu ? { at: JETZT_ISO, version: VERSION } : { at: fall.at, version: fall.version };
    assert.deepEqual(ergebnis, { beginn: erwartet, neu: fall.neu });
    assert.deepEqual(await bereiche.widerruf.tenantWiderrufBeginn(fall.id), erwartet, "Speicher haelt den Rueckgabewert");
  });
}

test("unbekannter Mandant: Erfassen wirft, nichts wird ohne Nachweis angenommen", async () => {
  await assert.rejects(bereiche.widerruf.erfassen(FREMD, EINGABE), /nicht gefunden/);
  assert.equal(await bereiche.widerruf.tenantWiderrufBeginn(FREMD), null);
});

test("neu erfasster Zeitpunkt steht mit Version auf der Platte, Wiederverwendung schreibt nichts", async () => {
  const datei = path.join(process.env.DATA_DIR, "store.json");
  fs.rmSync(datei);
  await bereiche.widerruf.erfassen("t_wb_1ms", EINGABE);
  assert.equal(fs.existsSync(datei), false);
  await bereiche.widerruf.erfassen(PLATTE, EINGABE);
  const gespeichert = JSON.parse(fs.readFileSync(datei, "utf8")).tenants.find((t) => t.id === PLATTE);
  assert.equal(gespeichert.widerrufBeginnAt, JETZT_ISO);
  assert.equal(gespeichert.widerrufBeginnVersion, VERSION);
});
