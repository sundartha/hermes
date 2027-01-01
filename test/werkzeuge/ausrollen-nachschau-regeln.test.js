import assert from "node:assert/strict";
import { test } from "node:test";

import { abschlussText, neueFehler, schnitt } from "../../tools/deploy-weg/nachschau.mjs";

const COMMIT = "a".repeat(40);
const LAUF = "https://github.com/o/r/actions/runs/78";
const VORLAGE = "https://github.com/o/r/issues/new?template=vorfall.yml";

for (const [auftrag, trennung] of [
  ["12:00:00.000", "12:00:00.000"],
  ["12:00:01.000", "12:01:00.000"],
  ["12:00:59.999", "12:01:00.000"],
]) {
  test(`Geht der Auftrag um ${auftrag} an Render, zählen Serverfehler ab ${trennung} zur neuen Version`, () => {
    assert.equal(new Date(schnitt(Date.parse(`2027-01-01T${auftrag}Z`))).toISOString(), `2027-01-01T${trennung}Z`);
  });
}

const fehler = (route, anzahl) => ({ route, statusklasse: "5xx", anzahl });

for (const [fall, davor, danach, neu] of [
  ["der erste Serverfehler einer Adresse ist neu", [], [fehler("/a", 1)], [{ route: "/a", anzahl: 1 }]],
  ["eine Adresse mit Serverfehlern in der Version davor ist nicht neu, auch wenn es mehr werden", [fehler("/a", 2)], [fehler("/a", 9)], []],
  ["eine Adresse, deren Serverfehler länger als 24 Stunden her sind, ist neu", [fehler("/a", 0)], [fehler("/a", 1)], [{ route: "/a", anzahl: 1 }]],
  ["Serverfehler auf einer anderen Adresse davor verdecken nichts", [fehler("/b", 2)], [fehler("/a", 1)], [{ route: "/a", anzahl: 1 }]],
  ["erfolgreiche Antworten davor verdecken nichts, und 4xx ist kein Serverfehler", [{ route: "/a", statusklasse: "2xx", anzahl: 50 }], [fehler("/a", 1), { route: "/b", statusklasse: "4xx", anzahl: 7 }], [{ route: "/a", anzahl: 1 }]],
  ["eine Adresse ohne Zuwachs an Serverfehlern ist nicht betroffen", [], [fehler("/a", 0)], []],
  ["der Minutenverbrauch antwortet ohne Preisliste gewollt mit 503 und zählt nicht", [], [fehler("/api/minutenverbrauch", 3)], []],
]) {
  test(`Neue Serverfehler nach dem Ausrollen: ${fall}`, () => {
    assert.deepEqual(neueFehler({ davor, danach }), neu);
  });
}

const A = { route: "/api/a", anzahl: 1 };
const B = { route: "/api/b/:id", anzahl: 31 };
const NICHT_GANZ = "Nicht die ganze Stunde geprüft: Diese Version sendet keine Messwerte mehr.";

for (const [fall, angaben, zeilen] of [
  ["keine neuen Serverfehler", { ausgang: "geprueft", betroffen: [] }, ["Eine Stunde nach dem Ausrollen: in Ordnung, keine neuen Serverfehler.", `Commit: ${COMMIT}`, `Lauf: ${LAUF}`]],
  ["zwei Adressen mit neuen Serverfehlern", { ausgang: "geprueft", betroffen: [A, B] }, ["Eine Stunde nach dem Ausrollen: neue Serverfehler.", "- /api/a: 1", "- /api/b/:id: 31", `Commit: ${COMMIT}`, `Lauf: ${LAUF}`, `Vorfall melden: ${VORLAGE}`]],
  ["Messwerte nicht lesbar", { ausgang: "nicht_lesbar", betroffen: [] }, ["Nicht geprüft: Die Messwerte der Produktion sind nicht lesbar.", `Commit: ${COMMIT}`, `Lauf: ${LAUF}`]],
  ["Version sendet nicht mehr, bis dahin ohne Serverfehler", { ausgang: "sendet_nicht_mehr", betroffen: [] }, [NICHT_GANZ, `Commit: ${COMMIT}`, `Lauf: ${LAUF}`]],
  ["Version sendet nicht mehr, bis dahin mit Serverfehlern", { ausgang: "sendet_nicht_mehr", betroffen: [A] }, [NICHT_GANZ, "- /api/a: 1", `Commit: ${COMMIT}`, `Lauf: ${LAUF}`, `Vorfall melden: ${VORLAGE}`]],
]) {
  test(`Die Abschlussmeldung eine Stunde nach dem Ausrollen sagt, was gemessen ist: ${fall}`, () => {
    assert.equal(abschlussText({ ...angaben, commit: COMMIT, laufUrl: LAUF, vorlageUrl: VORLAGE }), zeilen.join("\n"));
  });
}
