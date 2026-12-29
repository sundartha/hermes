import assert from "node:assert/strict";
import { test } from "node:test";

import dashboard from "../../docs/betrieb/grafana/dashboard.json" with { type: "json" };

const { panels } = dashboard;
const vonObenNachUnten = panels.toSorted((eins, zwei) => eins.gridPos.y - zwei.gridPos.y || eins.gridPos.x - zwei.gridPos.x);
const beginnBetrieb = vonObenNachUnten.findIndex(({ type, title }) => type === "row" && title === "Betrieb");
const heute = vonObenNachUnten.slice(1, Math.max(beginnBetrieb, 1));
const abfragenHeute = heute.flatMap(({ title, targets }) => targets.map(({ expr, instant }) => ({ title, expr, instant })));
const abfragenVon = (titel) => abfragenHeute.filter(({ title }) => title === titel).map(({ expr }) => expr);

const ueberdeckenSich = (eins, zwei) =>
  eins.x < zwei.x + zwei.w && zwei.x < eins.x + eins.w && eins.y < zwei.y + zwei.h && zwei.y < eins.y + eins.h;

const MESSGROESSE = /\bhermes_\w+/g;
const MAX_UEBER_DIE_SERVER = /\bmax(?: by \([^)]*\))? ?\((hermes_\w+)/g;

test("Das Dashboard beginnt mit dem Abschnitt Heute, darunter folgt der Abschnitt Betrieb", () => {
  assert.deepEqual(
    vonObenNachUnten.filter(({ type }) => type === "row").map(({ title }) => title),
    ["Heute", "Betrieb"],
    "Abschnitte von oben nach unten",
  );
  assert.deepEqual([vonObenNachUnten[0].type, vonObenNachUnten[0].title], ["row", "Heute"], "oberste Zeile");
});

test("Laufen zwei Server, zählt der Abschnitt Heute jeden Anruf einmal: Jede Abfrage nimmt zuerst das Maximum über die Server", () => {
  assert.notDeepEqual(abfragenHeute, [], "der Abschnitt Heute hat Abfragen");
  for (const { title, expr } of abfragenHeute) {
    const mitMax = [...expr.matchAll(MAX_UEBER_DIE_SERVER)].map(([, name]) => name);
    assert.deepEqual(mitMax, expr.match(MESSGROESSE), `${title}: ${expr}`);
  }
});

test("Das Panel Anrufe heute trennt nach Richtung und Ergebnis und lässt laufende Anrufe weg", () => {
  const abfragen = abfragenVon("Anrufe heute");
  assert.equal(abfragen.length, 1, "Abfragen im Panel Anrufe heute");
  assert.match(abfragen[0], /max by \(direction, ergebnis\) ?\(hermes_today_calls\{ergebnis!="laufend"\}\)/);
});

test("Laufende Anrufe stehen in einem eigenen Panel im Abschnitt Heute", () => {
  const laufende = abfragenHeute.filter(({ expr }) => expr.includes('ergebnis="laufend"'));
  assert.equal(laufende.length, 1, "Abfragen für laufende Anrufe");
  assert.notEqual(laufende[0].title, "Anrufe heute");
});

const WEITERE_TAGESZAHLEN = [
  { zahl: "die Gesprächsdauer je Richtung", abfrage: /max by \(direction\) ?\(hermes_today_talk_time_seconds\)/ },
  { zahl: "die Rückfragen", abfrage: /max ?\(hermes_today_consults\)/ },
  { zahl: "die Kosten in USD je Richtung", abfrage: /max by \(direction\) ?\(hermes_today_cost_usd\)/ },
  { zahl: "die Anmeldungen", abfrage: /max ?\(hermes_today_signups\)/ },
  { zahl: "die Abos je Tarif", abfrage: /max by \(plan\) ?\(hermes_subscriptions\)/ },
];

for (const { zahl, abfrage } of WEITERE_TAGESZAHLEN) {
  test(`Der Abschnitt Heute zeigt ${zahl}`, () => {
    assert.match(abfragenHeute.map(({ expr }) => expr).join("\n"), abfrage);
  });
}

test("Nach einem Ausfall zeigt der Abschnitt Heute keinen alten Wert: Jede Abfrage liest nur den jetzigen Stand", () => {
  assert.notDeepEqual(abfragenHeute, [], "der Abschnitt Heute hat Abfragen");
  assert.deepEqual(abfragenHeute.filter(({ instant }) => instant !== true).map(({ title }) => title), [], "Panels mit Verlauf statt jetzigem Stand");
});

test("Ein Verweis auf ein Panel führt immer zum selben: Jede Panel-Nummer kommt im Dashboard nur einmal vor", () => {
  const mitGleicherNummer = panels
    .filter(({ id }) => panels.filter((anderes) => anderes.id === id).length > 1)
    .map(({ id, title }) => `${id}: ${title}`);
  assert.deepEqual(mitGleicherNummer, [], "Panels, die sich eine Nummer teilen");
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
