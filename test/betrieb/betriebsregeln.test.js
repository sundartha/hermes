import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { burnrateAusdruck, pruefeAlarme } from "../../scripts/betrieb-pruefen.mjs";
import { ROOT } from "../helpers.js";
import { DIENSTE } from "../last/grafana-welt.js";

const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");
const REGELDATEI = "docs/betrieb/grafana/betriebsregeln.json";
const ALARMREGELN = "docs/betrieb/grafana/alarmregeln.json";
const ANRUFREGELN = "docs/betrieb/grafana/anrufregeln.json";
const SEITE = "docs/betrieb/alarme/heartbeat-fehlt.md";
const KOPIERT = [REGELDATEI, ALARMREGELN, ANRUFREGELN, "docs/betrieb/alarme", "src/utils"];

function kopiere(t) {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "betriebsregeln-"));
  t.after(() => fs.rmSync(wurzel, { recursive: true, force: true }));
  for (const pfad of KOPIERT) fs.cpSync(path.join(ROOT, pfad), path.join(wurzel, pfad), { recursive: true });
  return wurzel;
}

function mitDatei(t, datei, [alt, neu]) {
  const wurzel = kopiere(t);
  const ziel = path.join(wurzel, datei);
  const vorher = fs.readFileSync(ziel, "utf8");
  const nachher = vorher.replace(alt, neu);
  assert.notEqual(nachher, vorher, `die Kopie von ${datei} wurde geändert`);
  fs.writeFileSync(ziel, nachher);
  return wurzel;
}

const regelnIn = (wurzel) => JSON.parse(fs.readFileSync(path.join(wurzel, REGELDATEI), "utf8"));

function mitHeartbeat(t, [alt, neu]) {
  const wurzel = kopiere(t);
  const regeln = regelnIn(wurzel).map((regel) => (regel.uid === "heartbeat-fehlt" ? JSON.parse(JSON.stringify(regel).replace(alt, neu)) : regel));
  assert.notDeepEqual(regeln, regelnIn(wurzel), "die Regel heartbeat-fehlt wurde geändert");
  fs.writeFileSync(path.join(wurzel, REGELDATEI), JSON.stringify(regeln));
  return wurzel;
}

function mitRegel(t, { datei, uid }, aendere) {
  const wurzel = kopiere(t);
  const ziel = path.join(wurzel, datei);
  const regeln = JSON.parse(fs.readFileSync(ziel, "utf8"));
  fs.writeFileSync(ziel, JSON.stringify(regeln.map((regel) => (regel.uid === uid ? aendere(regel) : regel))));
  return wurzel;
}

const mitAbfrage = (expr) => (regel) => {
  const [abfrage, ...weitere] = regel.data;
  return { ...regel, data: [{ ...abfrage, model: { ...abfrage.model, expr } }, ...weitere] };
};

function starte(...argumente) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SKRIPT, ...argumente], { encoding: "utf8" });
  return { status, stdout, stderr };
}

test("die Betriebsregeln und das Dashboard des Repos sind grün: Exit 0 ohne Ausgabe", () => {
  assert.deepEqual(starte("--panels"), { status: 0, stdout: "", stderr: "" });
});

test("fehlt die Seite zu einem Alarm, endet die Prüfung mit Exit 1 und nennt die Seite", (t) => {
  const wurzel = kopiere(t);
  fs.rmSync(path.join(wurzel, SEITE));
  assert.deepEqual(starte("--wurzel", wurzel), { status: 1, stdout: "", stderr: `heartbeat-fehlt: Seite ${SEITE} fehlt\n` });
});

const WEICHT_AB = "heartbeat-fehlt: Schwelle, Dauer oder noDataState weicht von soll ab";

for (const [fall, ersetzung, befund] of [
  ["eine andere Schwelle", [/"params":\[/, '"params":[7'], WEICHT_AB],
  ["ein anderer Vergleich", [/"type":"[gl]t"/, '"type":"within_range"'], WEICHT_AB],
  ["eine andere Dauer", [/"for":"\d+m"/, '"for":"1h"'], WEICHT_AB],
  ["ein anderes Verhalten ohne Daten", [/"noDataState":"\w+"/, '"noDataState":"NoData"'], WEICHT_AB],
  ["ein fehlendes soll", [/"soll":\{[^}]*\},/, ""], WEICHT_AB],
  ["eine fehlende Dauer in soll und Regel", [/"dauer":"\d+m",(.*),"for":"\d+m"/, "$1"], WEICHT_AB],
  [
    "eine Kennzahl mit einem Buchstaben zu viel",
    ["hermes_eventloop_delay_p99_milliseconds", "hermes_eventloop_delay_p99_millisecondsx"],
    "heartbeat-fehlt: Kennzahl hermes_eventloop_delay_p99_millisecondsx gibt es nicht",
  ],
  [
    "eine Kennzahl mit falschem Anfang",
    ["hermes_eventloop_delay_p99_milliseconds", "hermez_eventloop_delay_p99_milliseconds"],
    "heartbeat-fehlt: Kennzahl hermez_eventloop_delay_p99_milliseconds gibt es nicht",
  ],
  ["keine Kennzahl", [/"expr":"(?:[^"\\]|\\.)*"/, '"expr":"vector(0)"'], "heartbeat-fehlt: expr nennt keine Kennzahl"],
]) {
  test(`Alarmregel heartbeat-fehlt: ${fall} wird gemeldet`, (t) => {
    assert.deepEqual(pruefeAlarme(mitHeartbeat(t, ersetzung)), [befund]);
  });
}

for (const titel of ["Symptom", "Prüfen", "Beheben", "Eskalieren"]) {
  test(`Alarmseite heartbeat-fehlt: Der fehlende Abschnitt ${titel} wird gemeldet`, (t) => {
    const wurzel = mitDatei(t, SEITE, [`## ${titel}\n`, "## Weiter\n"]);
    assert.deepEqual(pruefeAlarme(wurzel), [`heartbeat-fehlt: Abschnitt "## ${titel}" fehlt in ${SEITE}`]);
  });
}

test("Hat ein Kunde zwei laufende Abos, meldet der Alarm schon den ersten Fall: Schwelle größer als 0", (t) => {
  const { data } = regelnIn(kopiere(t)).find(({ uid }) => uid === "stripe-zwei-abos");
  const [abfrage, , { model: schwelle }] = data;
  assert.match(abfrage.model.expr, /\bhermes_stripe_subscription_conflict_total\b/);
  assert.deepEqual(schwelle.conditions.map(({ evaluator }) => evaluator), [{ type: "gt", params: [0] }]);
});

for (const [uid, bedeutung, kennzahlen] of [
  ["warteschlange-alter", "das Alter der ältesten wartenden Arbeit", ["hermes_queue_oldest_age_seconds"]],
  ["kapazitaet-leitungen", "belegte im Verhältnis zu vorhandenen Leitungen", ["hermes_lines_occupied", "hermes_lines_capacity"]],
  ["datenbank-speichern-fehlt", "gescheitertes Speichern", ["hermes_store_save_failed_total"]],
]) {
  test(`Der Alarm ${uid} wertet ${bedeutung} aus`, (t) => {
    const [abfrage] = regelnIn(kopiere(t)).find((regel) => regel.uid === uid).data;
    assert.deepEqual(abfrage.model.expr.match(/hermes_\w+/g), kennzahlen);
  });
}

test("eine Kennzahl, die die Quellen nicht mehr liefern, macht ihre Regel rot", (t) => {
  const wurzel = mitDatei(t, "src/utils/betriebsmessung.ts", ['"hermes.queue.oldest_age"', '"hermes.queue.anders"']);
  assert.deepEqual(pruefeAlarme(wurzel), ["warteschlange-alter: Kennzahl hermes_queue_oldest_age_seconds gibt es nicht"]);
});

const PRODUKTION = `instance=~"${DIENSTE.produktion}-.+"`;
const STAGING = `instance=~"${DIENSTE.test}-.+"`;
const HEARTBEAT = { datei: REGELDATEI, uid: "heartbeat-fehlt" };
const HEARTBEAT_ZAEHLT_STAGING_MIT = "heartbeat-fehlt: Kennzahl hermes_eventloop_delay_p99_milliseconds ist nicht auf die Produktion eingegrenzt";

test("zählt eine Alarmregel auch Staging mit, endet die Prüfung mit Exit 1 und nennt Regel und Kennzahl", (t) => {
  const wurzel = mitRegel(t, HEARTBEAT, mitAbfrage("count(hermes_eventloop_delay_p99_milliseconds) or vector(0)"));
  assert.deepEqual(starte("--wurzel", wurzel), { status: 1, stdout: "", stderr: `${HEARTBEAT_ZAEHLT_STAGING_MIT}\n` });
});

for (const [fall, regel, aendere, befund] of [
  [
    "heartbeat-fehlt zählt Staging statt der Produktion",
    HEARTBEAT,
    mitAbfrage(`count(hermes_eventloop_delay_p99_milliseconds{${STAGING}}) or vector(0)`),
    HEARTBEAT_ZAEHLT_STAGING_MIT,
  ],
  [
    "heartbeat-fehlt zählt alles außer der Produktion",
    HEARTBEAT,
    mitAbfrage(`count(hermes_eventloop_delay_p99_milliseconds{instance!~"${DIENSTE.produktion}-.+"}) or vector(0)`),
    HEARTBEAT_ZAEHLT_STAGING_MIT,
  ],
  [
    "heartbeat-fehlt bekommt eine zweite Abfrage, die Staging mitzählt",
    HEARTBEAT,
    (regel) => {
      const eingegrenzt = mitAbfrage(`count(hermes_eventloop_delay_p99_milliseconds{${PRODUKTION}}) or vector(0)`)(regel);
      const zweite = { refId: "D", model: { refId: "D", expr: "count(hermes_eventloop_delay_p99_milliseconds)" } };
      return { ...eingegrenzt, data: [...eingegrenzt.data, zweite] };
    },
    HEARTBEAT_ZAEHLT_STAGING_MIT,
  ],
  [
    "kapazitaet-leitungen teilt die belegten Leitungen der Produktion durch die vorhandenen beider Umgebungen",
    { datei: REGELDATEI, uid: "kapazitaet-leitungen" },
    mitAbfrage(`max by (anbieter) (hermes_lines_occupied{${PRODUKTION}}) / max by (anbieter) (hermes_lines_capacity)`),
    "kapazitaet-leitungen: Kennzahl hermes_lines_capacity ist nicht auf die Produktion eingegrenzt",
  ],
  [
    "http-dauer-p95 misst auch die Antworten von Staging",
    { datei: ALARMREGELN, uid: "http-dauer-p95" },
    mitAbfrage("histogram_quantile(0.95, sum by (le) (rate(hermes_http_server_duration_milliseconds_bucket[5m])))"),
    "http-dauer-p95: Kennzahl hermes_http_server_duration_milliseconds_bucket ist nicht auf die Produktion eingegrenzt",
  ],
  [
    "anruf-abbruchrate zählt in burnrate und expr die beendeten Anrufe beider Umgebungen",
    { datei: ANRUFREGELN, uid: "anruf-abbruchrate" },
    (regel) => {
      const burnrate = { ...regel.burnrate, gesamt: "hermes_call_ended_total" };
      return mitAbfrage(burnrateAusdruck(burnrate))({ ...regel, burnrate });
    },
    "anruf-abbruchrate: Kennzahl hermes_call_ended_total ist nicht auf die Produktion eingegrenzt",
  ],
]) {
  test(`Die Prüfung meldet genau eine Kennzahl ohne Eingrenzung: ${fall}`, (t) => {
    assert.deepEqual(pruefeAlarme(mitRegel(t, regel, aendere)), [befund]);
  });
}
