import assert from "node:assert/strict";
import { test } from "node:test";

import dashboard from "../../docs/betrieb/grafana/dashboard.json" with { type: "json" };
import { DIENSTE } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";
import { sendetVon } from "./hermes-reihen.js";

const { panels } = dashboard;
const vonObenNachUnten = panels.toSorted((eins, zwei) => eins.gridPos.y - zwei.gridPos.y || eins.gridPos.x - zwei.gridPos.x);
const beginnVon = (abschnitt) => vonObenNachUnten.findIndex(({ type, title }) => type === "row" && title === abschnitt);
const heute = vonObenNachUnten.slice(beginnVon("Heute") + 1, beginnVon("Betrieb"));
const abfragenHeute = heute.flatMap(({ title, targets }) => targets.map(({ instant }) => ({ title, instant })));

const ueberdeckenSich = (eins, zwei) =>
  eins.x < zwei.x + zwei.w && zwei.x < eins.x + eins.w && eins.y < zwei.y + zwei.h && zwei.y < eins.y + eins.h;

const HEUTE = [
  ["hermes_today_calls", { direction: "outbound", ergebnis: "angenommen" }, 5],
  ["hermes_today_calls", { direction: "outbound", ergebnis: "busy" }, 2],
  ["hermes_today_calls", { direction: "inbound", ergebnis: "angenommen" }, 3],
  ["hermes_today_calls", { direction: "outbound", ergebnis: "laufend" }, 1],
  ["hermes_today_talk_time_seconds", { direction: "outbound" }, 600],
  ["hermes_today_talk_time_seconds", { direction: "inbound" }, 90],
  ["hermes_today_consults", {}, 4],
  ["hermes_today_cost_usd", { direction: "outbound" }, 1.25],
  ["hermes_today_cost_usd", { direction: "inbound" }, 0.5],
  ["hermes_today_signups", {}, 6],
  ["hermes_subscriptions", { plan: "starter" }, 8],
  ["hermes_subscriptions", { plan: "plus" }, 7],
];
const serverMeldet = (instanz) => HEUTE.flatMap(([name, labels, wert]) => sendetVon(DIENSTE.produktion, instanz).stand(name, labels, wert));
const ZWEI_SERVER = [...serverMeldet("a"), ...serverMeldet("b")];

test("Das Dashboard beginnt mit dem Abschnitt Überblick und darin mit „Hier wartet der Kunde“ und „Daran liegt es“ daneben, darunter stehen die Fehler je Dienst und je Adresse, dann „Abstand zur Grenze“ und „Benutzte Werkzeuge“, danach folgen Kunden, Heute und Betrieb", () => {
  assert.deepEqual(
    vonObenNachUnten.filter(({ type }) => type === "row").map(({ title }) => title),
    ["Überblick", "Kunden", "Heute", "Betrieb"],
    "Abschnitte von oben nach unten",
  );
  assert.deepEqual(
    vonObenNachUnten.slice(0, 7).map(({ title }) => title),
    ["Überblick", "Hier wartet der Kunde", "Daran liegt es", "Fehler je Dienst", "Fehler je Adresse", "Abstand zur Grenze", "Benutzte Werkzeuge"],
    "oberste Zeile und die ersten sechs Panels",
  );
});

const ANGEZEIGT = [
  { panel: "Anrufe heute", zeigt: "die Anrufe nach Richtung und Ergebnis ohne die laufenden", werte: { "outbound angenommen": 5, "outbound busy": 2, "inbound angenommen": 3 } },
  { panel: "Laufende Anrufe, heute begonnen", zeigt: "nur die laufenden Anrufe", werte: { outbound: 1 } },
  { panel: "Gesprächsdauer heute", zeigt: "die Sekunden je Richtung", werte: { outbound: 600, inbound: 90 } },
  { panel: "Rückfragen heute", zeigt: "die Zahl der Rückfragen", werte: { "Rückfragen heute": 4 } },
  { panel: "Kosten heute (USD)", zeigt: "die Kosten je Richtung", werte: { outbound: 1.25, inbound: 0.5 } },
  { panel: "Anmeldungen heute", zeigt: "die Zahl der Anmeldungen", werte: { "Anmeldungen heute": 6 } },
  { panel: "Laufende Abos je Tarif", zeigt: "die Abos je Tarif", werte: { starter: 8, plus: 7 } },
];

for (const { panel, zeigt, werte } of ANGEZEIGT) {
  test(`„${panel}“ zeigt ${zeigt} und zählt bei zwei Servern nichts doppelt`, async () => {
    assert.deepEqual(await zeige(panel, { umgebung: "Produktion", reihen: ZWEI_SERVER }), werte);
  });
}

test("Nach einem Ausfall zeigt der Abschnitt Heute keinen alten Wert: Jede Abfrage liest nur den jetzigen Stand", () => {
  assert.notDeepEqual(abfragenHeute, [], "der Abschnitt Heute hat Abfragen");
  assert.deepEqual(abfragenHeute.filter(({ instant }) => instant !== true).map(({ title }) => title), [], "Panels mit Verlauf statt jetzigem Stand");
});

test("Der Betreiber sieht jedes Panel ganz: Keine zwei Panels im Dashboard überdecken sich", () => {
  const ueberdeckt = panels.flatMap((eins, stelle) =>
    panels
      .slice(stelle + 1)
      .filter((zwei) => ueberdeckenSich(eins.gridPos, zwei.gridPos))
      .map((zwei) => `${eins.title} / ${zwei.title}`),
  );
  assert.deepEqual(ueberdeckt, [], "Panels, die sich überdecken");
});
