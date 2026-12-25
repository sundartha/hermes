import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { KARTE, echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const SPEICHER = "speicher";
const EINGANG = "src/store.js";
const AUDIT_DATEIEN = ["src/audit-store.js", "src/durable-audit.js"];
const NUTZER = "src/anrufe/eingang.ts";
const UNTERDRUECKUNGEN = "eslint-suppressions.json";
const KIND_FRIST_MS = 60_000;
const GROSSE_AUSGABE = 268_435_456;

const roh = echteKarte();
const karte = karteAus(roh);
const speicher = roh.bausteine.find((eintrag) => eintrag.baustein === SPEICHER);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function importBefunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
}

function importeAmEingangVorbei() {
  const lauf = spawnSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    ["src", "--no-config", "--include-only", "^src", "--output-type", "json"],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  const { modules } = JSON.parse(lauf.stdout);
  const fremde = modules.filter(({ source }) => bausteinVon(source) !== SPEICHER);
  return fremde.flatMap(({ source, dependencies }) => {
    const vorbei = dependencies.filter(({ resolved }) => resolved !== EINGANG && bausteinVon(resolved) === SPEICHER);
    return vorbei.map(({ resolved }) => `${source} → ${resolved}`);
  });
}

test("Speicher-Eingang: der Baustein speicher hat in der echten Karte genau den einen Eingang src/store.js", () => {
  assert.ok(speicher, `${KARTE} führt keinen Baustein ${SPEICHER}`);
  assert.deepEqual(speicher.eingaenge, [EINGANG]);
});

for (const audit of AUDIT_DATEIEN) {
  test(`Speicher-Eingang: importiert ein Bereich ${audit} direkt, meldet die Prüfung genau einen Befund „ist kein Eingang von speicher“`, () => {
    assert.equal(bausteinVon(audit), SPEICHER, `${audit} gehört nicht zu ${SPEICHER}, die Prüfung sähe den Import gar nicht`);
    const zeilen = importBefunde(NUTZER, audit);
    assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
    assert.match(zeilen[0], /ist kein Eingang von speicher/);
  });
}

test("Speicher-Eingang: importiert ein Bereich src/store.js, meldet die Prüfung nichts", () => {
  assert.equal(bausteinVon(EINGANG), SPEICHER);
  assert.deepEqual(importBefunde(NUTZER, EINGANG), []);
});

test("Speicher-Eingang: keine Datei in src/ außerhalb des Speichers, auch nicht der Start, importiert eine Speicherdatei außer src/store.js", () => {
  assert.deepEqual(importeAmEingangVorbei(), [], `diese Importe müssen über ${EINGANG} laufen`);
});

test("Speicher-Eingang: src/store.js reicht makeAuditStore und makeDurableAudit als Funktionen weiter", async () => {
  const fassade = await import("../../src/store.js");
  assert.equal(typeof fassade.makeAuditStore, "function", "src/store.js liefert makeAuditStore nicht");
  assert.equal(typeof fassade.makeDurableAudit, "function", "src/store.js liefert makeDurableAudit nicht");
});

test("Speicher-Eingang: src/audit-store.js braucht keine ESLint-Unterdrückung mehr", () => {
  const unterdrueckt = JSON.parse(readFileSync(join(WURZEL, UNTERDRUECKUNGEN), "utf8"));
  assert.deepEqual(Object.keys(unterdrueckt).filter((datei) => AUDIT_DATEIEN.includes(datei)), []);
});
