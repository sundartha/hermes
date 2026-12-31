import { strict as assert } from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { pruefeAlarme } from "../../scripts/betrieb-pruefen.mjs";
import { ROOT } from "../helpers.js";

const REGELN = path.join("docs", "betrieb", "grafana", "alarmregeln.json");
const SEITEN = path.join("docs", "betrieb", "alarme");
const QUELLEN = path.join("src", "utils");

function kopiere() {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "alarmanleitungen-"));
  fs.mkdirSync(path.join(wurzel, "docs", "betrieb", "grafana"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, REGELN), path.join(wurzel, REGELN));
  fs.cpSync(path.join(ROOT, SEITEN), path.join(wurzel, SEITEN), { recursive: true });
  fs.cpSync(path.join(ROOT, QUELLEN), path.join(wurzel, QUELLEN), { recursive: true });
  return wurzel;
}

describe("Alarmregeln und Anleitungen", () => {
  it("Fehlt die Seite zu einer Alarmregel, wird genau diese Regel mit ihrer Seite gemeldet", () => {
    const wurzel = kopiere();
    fs.rmSync(path.join(wurzel, SEITEN, "db-pool-wartend.md"));
    assert.deepEqual(pruefeAlarme(wurzel), ["db-pool-wartend: Seite docs/betrieb/alarme/db-pool-wartend.md fehlt"]);
  });

  it("Fehlt einer Seite der Abschnitt Eskalieren, werden Regel, Abschnitt und Seite gemeldet", () => {
    const wurzel = kopiere();
    const seite = path.join(wurzel, SEITEN, "eventloop-p99.md");
    fs.writeFileSync(seite, fs.readFileSync(seite, "utf8").replace("## Eskalieren", "## Weiter"));
    assert.deepEqual(pruefeAlarme(wurzel), ['eventloop-p99: Abschnitt "## Eskalieren" fehlt in docs/betrieb/alarme/eventloop-p99.md']);
  });

  it("Verweist eine Regel mit runbook_url auf eine fremde Seite, werden die Regel und die richtige Seite gemeldet", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, REGELN);
    const regeln = JSON.parse(fs.readFileSync(datei, "utf8"));
    regeln.find((regel) => regel.uid === "http-dauer-p95").annotations.runbook_url = "docs/betrieb/alarme/anderes.md";
    fs.writeFileSync(datei, JSON.stringify(regeln));
    assert.deepEqual(pruefeAlarme(wurzel), ["http-dauer-p95: runbook_url muss docs/betrieb/alarme/http-dauer-p95.md sein"]);
  });
});
