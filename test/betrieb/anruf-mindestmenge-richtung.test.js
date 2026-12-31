import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "../helpers.js";
import { DIENSTE } from "../last/grafana-welt.js";
import { werteAlarmAus } from "./alarm-auswertung.js";
import { MINUTEN_SEIT_START, sendetVon } from "./hermes-reihen.js";

const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");
const GRAFANA = path.join("docs", "betrieb", "grafana");
const SEITEN = path.join("docs", "betrieb", "alarme");
const QUELLEN = path.join("src", "utils");

function kopiere(aendere = (regeln) => regeln) {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "anruf-menge-"));
  fs.mkdirSync(path.join(wurzel, GRAFANA), { recursive: true });
  for (const name of ["alarmregeln.json", "anrufregeln.json"]) {
    fs.copyFileSync(path.join(ROOT, GRAFANA, name), path.join(wurzel, GRAFANA, name));
  }
  const ziel = path.join(wurzel, GRAFANA, "anrufregeln.json");
  fs.writeFileSync(ziel, JSON.stringify(aendere(JSON.parse(fs.readFileSync(ziel, "utf8")))));
  fs.cpSync(path.join(ROOT, SEITEN), path.join(wurzel, SEITEN), { recursive: true });
  fs.cpSync(path.join(ROOT, QUELLEN), path.join(wurzel, QUELLEN), { recursive: true });
  return wurzel;
}

function lauf(wurzel, ...args) {
  return spawnSync(process.execPath, [SKRIPT, "--wurzel", wurzel, ...args], { encoding: "utf8" });
}

function ausdruecke() {
  const ausgabe = lauf(kopiere(), "--regeln");
  assert.equal(ausgabe.status, 0, ausgabe.stderr);
  return Object.fromEntries(JSON.parse(ausgabe.stdout).map((regel) => [regel.uid, regel.expr]));
}

const { zaehler, verteilung } = sendetVon(DIENSTE.produktion);
const jeMinute = (anzahl) => anzahl / MINUTEN_SEIT_START;
const begonnen = (direction, anzahl) => zaehler("hermes_call_started_total", { direction }, jeMinute(anzahl));
const beendet = (direction, anzahl, labels) => zaehler("hermes_call_ended_total", { direction, ...labels }, jeMinute(anzahl));
const nach30SekundenAngenommen = (direction, anzahl) => [
  begonnen(direction, anzahl),
  verteilung("hermes_call_answer_time_seconds", { direction }, { grenzen: [5, 10, 50], wert: 30, jeMinute: jeMinute(anzahl) }),
];

const ZU_LANGSAM_ANGENOMMEN = [
  ["10 eingehende und 200 ausgehende Anrufe in vier Stunden, alle erst nach 30 Sekunden angenommen", "meldet nicht", [...nach30SekundenAngenommen("inbound", 10), ...nach30SekundenAngenommen("outbound", 200)]],
  ["40 eingehende Anrufe in vier Stunden, alle erst nach 30 Sekunden angenommen", "meldet", nach30SekundenAngenommen("inbound", 40)],
];

describe("Mindestmenge der Anrufregeln nach Richtung", () => {
  for (const [lage, erwartet, reihen] of ZU_LANGSAM_ANGENOMMEN) {
    it(`Der Alarm zur Annahmezeit ${erwartet}: ${lage}`, async () => {
      const { ergebnis, gemessen } = await werteAlarmAus("anruf-annahmezeit", reihen.flat());
      assert.equal(ergebnis, erwartet, `Anteil zu spät angenommener Anrufe ${gemessen}`);
    });
  }

  it("Annahmezeit misst nur eingehende Anrufe und gilt bis 5 Sekunden als gut", () => {
    const messreihen = ausdruecke()["anruf-annahmezeit"].match(/hermes_call_answer_time\w*(\{[^}]*\})?/g);
    assert.deepEqual(
      messreihen.filter((reihe) => !reihe.includes('direction="inbound"')),
      [],
      "keine Messreihe der Annahmezeit enthält ausgehende Anrufe",
    );
    const gute = messreihen.filter((reihe) => reihe.includes("_bucket"));
    assert.ok(gute.length > 0, "die Regel zählt rechtzeitig angenommene Anrufe");
    assert.deepEqual(gute.filter((reihe) => !reihe.includes('le="5"')), []);
  });

  for (const [uid, labels, was] of [
    ["anruf-erfolgsquote", { ergebnis: "failed", grund: "error" }, "alle Anrufe scheitern"],
    ["anruf-abbruchrate", { ergebnis: "canceled", grund: "canceled" }, "alle Anrufe brechen ab"],
  ]) {
    it(`Der Alarm ${uid} meldet auch, wenn die 20 Anrufe nur aus ein- und ausgehenden zusammenkommen, wenn ${was}`, async () => {
      const reihen = ["inbound", "outbound"].flatMap((direction) => [begonnen(direction, 12), beendet(direction, 12, labels)]);
      const { ergebnis: gemeldet, gemessen } = await werteAlarmAus(uid, reihen.flat());
      assert.equal(gemeldet, "meldet", `Anteil schlechter Anrufe ${gemessen}`);
    });
  }
});
